// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Job } from "../src/core/index.ts";
import { DEFAULT_DB, Store } from "../src/store.ts";
import {
  Semaphore,
  WeaverError,
  classify,
  parseDuration,
  sentence,
  startWeaver,
} from "../src/weaver.ts";
import type { WeaverDeps } from "../src/weaver.ts";

/**
 * The weaver enqueues a batch and monitors it. It does not execute: workers
 * claim/hold/done/fail on their own, and the weaver lands what came back green.
 * These tests drive the store the way a worker would, so no agent is spawned.
 */

const START = Date.UTC(2026, 11, 3, 10, 0, 0);

const BRIEF = `# Task: a fake issue

## Seam

the seam

## What to build

something

## Definition of done

- it works

## Verification

\`./checks\`

## Non-goals

- nothing else

## Surface delta

none

## Size

S
`;

// A hook runs the checks with git's own variables pointing at the hook's
// repository. `git init` with `GIT_DIR` set initialises that repository again,
// and marks it bare, so those variables must not reach the temp repository.
const GIT_ENV: NodeJS.ProcessEnv = { ...process.env };
for (const name of [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]) {
  delete GIT_ENV[name];
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-weaver-"));
  try {
    mkdirSync(join(dir, "plan/issues"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: dir, env: GIT_ENV });
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function issues(dir: string, ...names: string[]): void {
  for (const name of names) writeFileSync(join(dir, "plan/issues", `${name}.md`), BRIEF);
}

test("the semaphore holds at most N at once and hands a freed slot on", async () => {
  const sem = new Semaphore(2);
  await sem.acquire();
  await sem.acquire();
  assert.equal(sem.inFlight, 2);
  let third = false;
  const waiting = sem.acquire().then(() => {
    third = true;
  });
  await Promise.resolve();
  assert.equal(third, false, "a third acquire waits while two are held");
  sem.release();
  await waiting;
  assert.equal(third, true);
  sem.release();
  sem.release();
});

test("a duration is a whole number and a unit", () => {
  assert.equal(parseDuration("4h"), 4 * 60 * 60 * 1000);
  assert.equal(parseDuration("90m"), 90 * 60 * 1000);
  assert.throws(() => parseDuration("soon"), WeaverError);
});

test("the sentence is a function of its input, not of the clock", () => {
  const weaver = { id: "s1", concurrency: 1, startedAt: START, deadlineAt: null };
  const verdicts = [
    { issue: "a", kind: "landed" as const, detail: "" },
    { issue: "b", kind: "failed" as const, detail: "exit 1" },
  ] as const;
  const one = sentence({ weaver, verdicts: [...verdicts], microUsd: 0, at: START, closed: true, meanRunMs: null });
  const two = sentence({ weaver, verdicts: [...verdicts], microUsd: 0, at: START, closed: true, meanRunMs: null });
  assert.equal(one, two);
  assert.match(one, /landed/);
});

test("a missing job is a decision; a queued job is pending, then a decision once closing", () => {
  const record = { issue: "a", jobId: "s1-a", path: "plan/issues/a.md", startedAt: null, endedAt: null, outcome: null, detail: null };
  assert.equal(classify(record, undefined, false).kind, "decision");
  const queued = { state: "queued", attempts: 0 } as unknown as Job;
  assert.equal(classify(record, queued, false).kind, "pending");
  assert.equal(classify(record, queued, true).kind, "decision");
});

test("startWeaver refuses a missing issue and writes nothing", async () => {
  await withTemp(async (dir) => {
    await assert.rejects(
      startWeaver(
        { issues: ["nope"], concurrency: 1, repo: dir },
        { cwd: dir, now: () => START, out: () => undefined, err: () => undefined },
      ),
      /no task file/,
    );
    assert.equal(existsSync(join(dir, "var/weaver.db")), false, "a refusal leaves no record");
  });
});

test("startWeaver enqueues one job per issue and closes when the deadline is already past", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a", "b");
    const closed = await startWeaver(
      { issues: ["a", "b"], concurrency: 2, repo: dir, base: "main", id: "s1", deadlineMs: 0 },
      {
        cwd: dir,
        now: () => START,
        out: () => undefined,
        err: () => undefined,
        sleep: async () => undefined,
      },
    );
    assert.equal(closed.closed, true);
    const store = Store.open(join(dir, DEFAULT_DB));
    try {
      const a = await store.job("s1-a");
      const b = await store.job("s1-b");
      assert.ok(a !== undefined && b !== undefined, "both jobs are in the store");
      assert.equal(a?.repo, dir);
    } finally {
      store.close();
    }
  });
});

test("startWeaver monitors: a job finished green is landed and the sentence says so", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a");
    // The worker: on the first poll, claim the job and report it succeeded.
    const clock = { at: START };
    let claimed = false;
    const sleep = async (): Promise<void> => {
      if (claimed) return;
      claimed = true;
      const store = Store.open(join(dir, DEFAULT_DB));
      try {
        const lease = await store.claim("w", 120_000, clock.at);
        if (lease !== null) await store.finish(lease.jobId, lease.fence, "succeeded", clock.at, {
          branch: `job/${lease.jobId}`,
          head: "a".repeat(40),
        });
      } finally {
        store.close();
      }
    };
    const landCalls: string[] = [];
    const deps: WeaverDeps = {
      cwd: dir,
      now: () => clock.at,
      out: () => undefined,
      err: () => undefined,
      sleep,
      pollMs: 1,
      forge: {
        submit: async () => undefined,
        remove: async () => undefined,
        land: async (candidate) => {
          landCalls.push(candidate.branch);
          return { landed: true, branch: candidate.branch };
        },
      },
    };
    const closed = await startWeaver(
      { issues: ["a"], concurrency: 1, repo: dir, base: "main", id: "s1", deadlineMs: 60_000 },
      deps,
    );
    assert.equal(closed.clean, true, closed.sentence);
    assert.equal(landCalls.length, 1, "the green branch was landed once");
    assert.match(closed.sentence, /landed/);
  });
});
