// SPDX-License-Identifier: LicenseRef-Proprietary
// 0098: the cost of a finished run is charged to its issue (`JOB-issue-spend`).
// The runner writes one ledger row per run, under `<job id>#<fence>`, and the
// pass that records the run adds what that row holds to the issue's thread.
// Every case builds a real repository with a real `main`, because the approved
// issues and their commit are read from git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Ledger } from "../src/ledger.ts";
import { Store } from "../src/store.ts";
import {
  applyAction,
  DEFAULT_THREADS_DB,
  issueModel,
  openApprovedThread,
  tickCommand,
} from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Action, Thread } from "../src/core/index.ts";
import type { tick } from "../src/tick.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
/** The one issue every case works. */
const A = "0002-a-brief";
/** The thread's first attempt, and the second. */
const FIRST = `${A}-1`;
const SECOND = `${A}-2`;
/** What one run's row is made to cost, in micro-USD: a million input tokens. */
const RUN_MICROS = 1_000;

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  LOOM_MODEL: ALLOWED,
  LOOM_MODELS_ALLOWED: ALLOWED,
  LOOM_DAY_CAP_USD: "25.00",
};
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete ENV[name];

function git(cwd: string, args: readonly string[]): string {
  const ran = spawnSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", env: ENV },
  );
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

/** One brief, approved. */
function brief(id: string): string {
  return [
    "---",
    `id: ${id}`,
    "blocked-by: []",
    "approved: 2026-12-03",
    "---",
    `# ${id}`,
    "",
    "## Definition of done",
    "",
    "it works",
    "",
  ].join("\n");
}

interface Fixture {
  /** The clone the tick reads: `--repo=app` resolves to it. */
  repo: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** The commit `main` holds. */
  main: string;
  run: (extra?: Parameters<typeof tick>[1]) => Promise<{ lines: string[]; code: number }>;
}

/**
 * A temporary repository with `A` approved and no blocker, and a home
 * directory for the stores. The clone has an origin, so the tick's fetch has a
 * remote to fetch from.
 */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-spend-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", `${A}.md`), brief(A));
      writeFileSync(join(seed, "README.md"), "app\n");
      git(seed, ["add", "-A"]);
      git(seed, ["commit", "--quiet", "-m", "chore: seed"]);
      git(seed, ["push", "--quiet", "origin", "main"]);

      const home = join(dir, "home");
      mkdirSync(home, { recursive: true });
      const clone = join(home, "var", "repos", "app");
      mkdirSync(dirname(clone), { recursive: true });
      git(dir, ["clone", "--quiet", origin, clone]);

      const lines: string[] = [];
      const run: Fixture["run"] = async (extra = {}) => {
        lines.length = 0;
        const code = await tickCommand(["--repo=app"], {
          cwd: home,
          env: ENV,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: () => undefined,
          ...extra,
        });
        return { lines: [...lines], code };
      };

      await fn({ repo: clone, home, main: git(clone, ["rev-parse", "main"]), run });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The kinds of the lines one pass printed, in order. */
function kinds(lines: readonly string[]): string[] {
  return lines.map((line) => line.split(" ")[0] ?? "");
}

/** What the one thread holds now. */
function threadOf(home: string): Thread | undefined {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    return threads.get("app", A);
  } finally {
    threads.close();
  }
}

/** The job store, for the cases that end a job. */
function jobsOf(home: string): Store {
  return Store.open(join(home, "var", "loom.db"));
}

/**
 * Open the thread as `loom approve` does and let one pass queue its first
 * attempt, so the thread is `running` with a job in the store.
 */
async function started(f: Fixture): Promise<void> {
  const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
  try {
    openApprovedThread(threads, {
      target: "app",
      issue: A,
      inputCommit: f.main,
      model: issueModel([ALLOWED], ALLOWED),
      createdAt: NOW,
    });
    const ready = threads.makeReady("app", A, NOW);
    assert.equal(ready.ok, true, ready.ok ? "" : ready.message);
  } finally {
    threads.close();
  }
  const queued = await f.run({ main: f.main });
  assert.deepEqual(kinds(queued.lines), ["enqueue"]);
  assert.equal(threadOf(f.home)?.state, "running", "the pass moved the thread to running");
}

/**
 * One ledger row for one run of `job`, as the runner writes it: the run id is
 * the job's with the fence, and the row is priced by the shipped rates from
 * what the run measured. A million input tokens on the allowed model is
 * `RUN_MICROS`.
 */
function writeRunRow(f: Fixture, job: string, fence: number): void {
  const ledger = Ledger.open(join(f.home, "var", "loom.db"));
  try {
    const row = ledger.addRun({
      runId: `${job}#${fence}`,
      project: "app",
      kind: "task",
      startedAt: new Date(NOW).toISOString(),
      endedAt: new Date(NOW + 60_000).toISOString(),
      sessionId: null,
      issue: null,
      repo: f.repo,
      measured: {
        sandboxMs: 60_000,
        cpuMs: null,
        vcpuMilli: 0,
        mib: 0,
        diskMb: 0,
        model: "deepseek-v4.1-flash-1017",
        // 50,000 tokens at $0.02 per million is 1,000 micro-USD, whole.
        tokensIn: RUN_MICROS * 50,
        tokensOut: 0,
        tokensCached: 0,
        tokensCacheWrite: 0,
      },
    });
    assert.equal(row.microUsd, RUN_MICROS, "the run's row is what prices it");
  } finally {
    ledger.close();
  }
}

/**
 * The end of a run, as the worker's result leaves it: the job's own state, and
 * the thread as the pass that reads it finds it. A red run leaves the thread
 * `running`, because only a green result moves it.
 */
async function endJob(
  f: Fixture,
  job: string,
  outcome: "succeeded" | "failed",
  candidate: { branch: string; head: string } | null,
): Promise<void> {
  const jobs = jobsOf(f.home);
  try {
    const queued = await jobs.job(job);
    assert.notEqual(queued, undefined, `the pass queued ${job}`);
    const lease = await jobs.claim("worker-1", 0, NOW);
    assert.equal(lease?.jobId, job);
    if (outcome === "failed") {
      await jobs.finish(job, lease?.fence ?? 0, "failed", NOW + 60_000, null);
    } else {
      assert.notEqual(candidate, null);
      await jobs.finish(job, lease?.fence ?? 0, "succeeded", NOW + 60_000, candidate);
    }
  } finally {
    jobs.close();
  }
}

test(
  "a failed run leaves its issue charged what its ledger row holds",
  withRepo(async (f) => {
    await started(f);
    writeRunRow(f, FIRST, 1);
    await endJob(f, FIRST, "failed", null);

    const pass = await f.run({ main: f.main });
    assert.equal(pass.code, 0);

    const thread = threadOf(f.home);
    assert.equal(thread?.state, "running", "a red run does not move its thread");
    assert.equal(thread?.spentMicroUsd, RUN_MICROS, "the issue carries the run's cost");
  }),
);

test(
  "a successful run leaves its issue charged what its ledger row holds",
  withRepo(async (f) => {
    await started(f);
    writeRunRow(f, FIRST, 1);
    await endJob(f, FIRST, "succeeded", { branch: `job/${FIRST}`, head: f.main });

    const pass = await f.run({ main: f.main });
    assert.equal(pass.code, 0);

    const thread = threadOf(f.home);
    assert.equal(thread?.state, "candidate", "the green run offers its candidate");
    assert.equal(thread?.spentMicroUsd, RUN_MICROS, "the issue carries the run's cost");
  }),
);

test(
  "a second pass over the same finished run charges nothing",
  withRepo(async (f) => {
    await started(f);
    writeRunRow(f, FIRST, 1);
    await endJob(f, FIRST, "failed", null);

    const first = await f.run({ main: f.main });
    assert.equal(first.code, 0);
    assert.equal(threadOf(f.home)?.spentMicroUsd, RUN_MICROS);

    // The second pass reads the same job's row and finds the thread's attempts
    // already charged: the total is the ledger's, and it adds nothing.
    const second = await f.run({ main: f.main });
    assert.equal(second.code, 0);
    assert.equal(
      threadOf(f.home)?.spentMicroUsd,
      RUN_MICROS,
      "a run is charged once, whatever the number of passes",
    );

    // A third pass over the same run adds nothing either.
    const third = await f.run({ main: f.main });
    assert.equal(third.code, 0);
    assert.equal(
      threadOf(f.home)?.spentMicroUsd,
      RUN_MICROS,
      "and a third pass finds the same total",
    );
  }),
);


test(
  "an issue whose spend reached its budget gets no new run, and the park names both amounts",
  withRepo(async (f) => {
    // The thread's budget is the one a pass opens a thread with; the first
    // run costs all of it, and the pass reads that before it starts a second.
    const budget = 5_000_000;
    await started(f);
    const ledger = Ledger.open(join(f.home, "var", "loom.db"));
    try {
      const row = ledger.addRun({
        runId: `${FIRST}#1`,
        project: "app",
        kind: "task",
        startedAt: new Date(NOW).toISOString(),
        endedAt: new Date(NOW + 60_000).toISOString(),
        sessionId: null,
        issue: null,
        repo: f.repo,
        measured: {
          sandboxMs: 60_000,
          cpuMs: null,
          vcpuMilli: 0,
          mib: 0,
          diskMb: 0,
          model: "deepseek-v4.1-flash-1017",
          // The shipped input price is 20,000 micro-USD per million tokens, so
          // this many tokens cost the whole budget to the micro.
          tokensIn: (budget * 1_000_000) / 20_000, 
          tokensOut: 0,
          tokensCached: 0,
          tokensCacheWrite: 0,
        },
      });
      assert.equal(row.microUsd, budget, "the run spent the whole budget");
    } finally {
      ledger.close();
    }
    await endJob(f, FIRST, "failed", null);

    const pass = await f.run({ main: f.main });
    assert.equal(pass.code, 0);
    assert.deepEqual(kinds(pass.lines), ["park"], "a thread at its budget is stopped");

    const thread = threadOf(f.home);
    assert.equal(thread?.state, "parked");
    assert.equal(thread?.spentMicroUsd, budget);
    assert.match(thread?.reason ?? "", new RegExp(`${budget} of ${budget} micro-USD`));
    assert.match(
      pass.lines[0] ?? "",
      new RegExp(`${budget} of ${budget} micro-USD`),
      "the line names both amounts",
    );

    // Nothing started: the thread has its one attempt, and the next pass is
    // silent because a parked thread waits on a person's word.
    const jobs = jobsOf(f.home);
    try {
      assert.equal(await jobs.job(SECOND), undefined, "no second attempt was queued");
    } finally {
      jobs.close();
    }
    const again = await f.run({ main: f.main });
    assert.deepEqual(again.lines, []);
  }),
);

test(
  "a cancel of a live attempt charges what its ledger row holds",
  withRepo(async (f) => {
    await started(f);
    writeRunRow(f, FIRST, 1);
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const jobs = jobsOf(f.home);
    const ledger = Ledger.open(join(f.home, "var", "loom.db"));
    try {
      const cancel: Action = {
        kind: "cancel",
        target: "app",
        issue: A,
        job: FIRST,
        reason: "the owner took it back",
      };
      await applyAction(cancel, {
        repo: f.repo,
        base: "main",
        now: NOW,
        env: ENV,
        cwd: f.home,
        threads,
        jobs,
        ledger,
      });
    } finally {
      ledger.close();
      jobs.close();
      threads.close();
    }
    assert.equal(threadOf(f.home)?.spentMicroUsd, RUN_MICROS);
  }),
);
