// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  failureFromLand,
  failureFromRun,
  FixDb,
  fixGuard,
  fixJobId,
  fixTaskText,
  landFix,
  MAX_FIX_ATTEMPTS,
  NEEDS_HUMAN,
  onFailure,
  OUTPUT_LINES,
  tailLines,
} from "../src/fix.ts";
import type { Failure, FixDeps } from "../src/fix.ts";
import { land } from "../src/land.ts";
import type { LandResult } from "../src/land.ts";
import { describeFix, healLand, healRun, issueOf, runnerCommand } from "../src/runner.ts";
import type { RunOutcome } from "../src/runner.ts";
import { startWeaver } from "../src/weaver.ts";
import { Store } from "../src/store.ts";
import type { Job } from "../src/core/index.ts";

/**
 * The fix loop turns a red head into one task, twice at most. Every test that
 * touches git builds a real origin in a temp directory; the question each asks
 * is what the store holds and where `main` is afterwards.
 */

function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[name];
  const ran = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env },
  );
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

const TRAILER = "\n\ncharacter: flax";

/** The check prints 300 numbered lines and fails if `bad.txt` exists. */
const CHECKS = "sh -c 'seq 1 300; test ! -e bad.txt'\n";

const ISSUE = `# 0099. Thing

## Definition of done

- [ ] \`bad.txt\` does not exist
- [ ] the thing works

## Verification

\`./checks\`

## Non-goals

- nothing else

## Surface delta

none

## Size

S
`;

interface Fixture {
  dir: string;
  origin: string;
  lander: string;
  /** Push a branch cut from `from` (default origin/main) with `files`; returns the head. */
  push: (branch: string, files: Record<string, string>, from?: string) => string;
  landOptions: (branch: string) => Parameters<typeof land>[0];
}

function withFixture(fn: (f: Fixture) => void | Promise<void>): void | Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-fix-test-"));
  const origin = join(dir, "origin.git");
  git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
  const seed = join(dir, "seed");
  git(dir, "clone", "--quiet", origin, seed);
  git(seed, "checkout", "--quiet", "-b", "main");
  const write = (clone: string, files: Record<string, string>, message: string): string => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(clone, path)), { recursive: true });
      writeFileSync(join(clone, path), body);
    }
    git(clone, "add", "-A");
    git(clone, "commit", "--quiet", "-m", message);
    return git(clone, "rev-parse", "HEAD");
  };
  write(seed, { ".loom/checks": CHECKS, "README.md": "app\n", "eslint.config.mjs": "export default [];\n" }, `chore: start${TRAILER}`);
  git(seed, "push", "--quiet", "origin", "main");
  const lander = join(dir, "lander");
  git(dir, "clone", "--quiet", origin, lander);

  let n = 0;
  const fixture: Fixture = {
    dir,
    origin,
    lander,
    push: (branch, files, from = "origin/main") => {
      n += 1;
      const clone = join(dir, `agent-${n}`);
      git(dir, "clone", "--quiet", origin, clone);
      git(clone, "checkout", "--quiet", "-B", branch, from);
      const sha = write(clone, files, `feat: change${TRAILER}`);
      git(clone, "push", "--quiet", "origin", `${branch}:${branch}`);
      return sha;
    },
    landOptions: (branch) => ({
      repo: lander,
      branch,
      db: join(dir, "land.db"),
      holder: "test-lander",
      character: "flax",
      now: () => 1_000,
    }),
  };
  const done = (): void => rmSync(dir, { recursive: true, force: true });
  let result: void | Promise<void>;
  try {
    result = fn(fixture);
  } catch (error) {
    done();
    throw error;
  }
  return Promise.resolve(result).finally(done);
}

function failure(extra: Partial<Failure> = {}): Failure {
  return {
    issue: "0099-thing",
    repo: "app",
    branch: "job/0099",
    head: "a".repeat(40),
    command: "./checks",
    output: "boom\n",
    ...extra,
  };
}

function withLoop(fn: (deps: FixDeps, store: Store, db: FixDb, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-fix-loop-"));
  const store = Store.open(join(dir, "loom.db"));
  const db = FixDb.open(join(dir, "fix.db"));
  let clock = 5_000;
  const deps: FixDeps = { jobs: store, db, now: () => (clock += 1), cwd: dir };
  return fn(deps, store, db, dir).finally(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

test("tailLines keeps the last N lines and drops the trailing newline", () => {
  assert.equal(tailLines("a\nb\nc\n", 2), "b\nc");
  assert.equal(tailLines("a\nb", 5), "a\nb");
  const many = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n");
  const kept = tailLines(many).split("\n");
  assert.equal(kept.length, OUTPUT_LINES);
  assert.equal(kept[0], "line 301");
  assert.equal(kept.at(-1), "line 500");
});

test("a red land on a fixture becomes a task with the command, the last 200 lines and the definition of done", async () => {
  await withFixture(async (f) => {
    const head = f.push("job/0099", { "bad.txt": "x\n" });
    const result = land(f.landOptions("job/0099"));
    assert.equal(result.landed, false);
    const red = failureFromLand(result, { issue: "0099-thing", repo: "app", head });
    assert.ok(red, "a failed check is a failure the loop takes");
    assert.equal(red.command, "sh -c 'seq 1 300; test ! -e bad.txt'");

    await withLoop(async (deps, store) => {
      const made = await onFailure(red, ISSUE, deps);
      assert.equal(made.kind, "enqueued");
      if (made.kind !== "enqueued") return;
      const text = readFileSync(made.taskPath, "utf8");

      assert.match(text, /^# Fix 0099-thing: attempt 1 of 2/);
      assert.ok(text.includes("job/0099"), "the branch");
      assert.ok(text.includes(head), "the failed head");
      assert.ok(text.includes("sh -c 'seq 1 300; test ! -e bad.txt'"), "the failing command");
      assert.ok(/^300$/m.test(text) && /^101$/m.test(text), "the tail of the output");
      assert.ok(!/^100$/m.test(text), "and not more than 200 lines of it");
      assert.ok(text.includes("- [ ] `bad.txt` does not exist"), "the definition of done");
      assert.ok(!text.includes("./checks\n"), "and not the rest of the brief");
      assert.match(text, /checks belong to the repository, not to this fix/);
      assert.ok(text.includes(".loom/checks"));

      // The job continues the failed head and runs ahead of ordinary work.
      assert.equal(made.job.base, head);
      assert.equal(made.job.task, made.taskPath);
      assert.equal(made.job.priority, 100);
      assert.equal(made.job.id, fixJobId("0099-thing", head));
      assert.equal((await store.jobs()).length, 1);
    });
  });
});

test("fixTaskText is a pure function of the failure", () => {
  assert.equal(fixTaskText(failure(), ISSUE, 1), fixTaskText(failure(), ISSUE, 1));
  assert.notEqual(fixTaskText(failure(), ISSUE, 1), fixTaskText(failure(), ISSUE, 2));
});

test("a brief with no definition of done is carried whole", () => {
  const legacy = "# Task\n\n## What to build\n\n- the thing\n";
  assert.ok(fixTaskText(failure(), legacy, 1).includes("- the thing"));
});

test("a land that failed for another reason is not a failure the loop takes", () => {
  const landed = (reason: string): LandResult => ({
    landed: false,
    branch: "job/x",
    reason: reason as never,
    detail: "d",
  });
  for (const reason of ["locked", "lock-lost", "moved", "push-refused", "missing-branch", "nothing-to-land", "no-checks"]) {
    assert.equal(failureFromLand(landed(reason), { issue: "i", repo: "r", head: "h" }), undefined, reason);
  }
  assert.ok(failureFromLand(landed("policy"), { issue: "i", repo: "r", head: "h" }));
});

test("one fix task per failed head: the same failure twice is one task", async () => {
  await withLoop(async (deps, store, db) => {
    const first = await onFailure(failure(), ISSUE, deps);
    const again = await onFailure(failure(), ISSUE, deps);
    assert.equal(first.kind, "enqueued");
    assert.equal(again.kind, "duplicate");
    if (first.kind !== "enqueued" || again.kind !== "duplicate") return;
    assert.equal(again.job.id, first.job.id);
    assert.equal((await store.jobs()).length, 1);
    assert.equal(db.attempts("app", "0099-thing").length, 1, "a replay is not a second attempt");
    const events = (await store.events(0)).filter((e) => e.kind === "job.queued");
    assert.equal(events.length, 1);
  });
});

test("a replay after a crash between the count and the enqueue still enqueues", async () => {
  await withLoop(async (deps, store, db) => {
    db.decide("app", "0099-thing", failure().head, 1);
    assert.equal((await store.jobs()).length, 0, "the task was never enqueued");
    const result = await onFailure(failure(), ISSUE, deps);
    assert.equal(result.kind, "duplicate");
    assert.equal((await store.jobs()).length, 1);
  });
});

test("two attempts, then needs:human, and never a third task", async () => {
  await withLoop(async (deps, store, db) => {
    const heads = ["1", "2", "3", "4"].map((c) => c.repeat(40));
    const results = [];
    for (const head of heads) results.push(await onFailure(failure({ head }), ISSUE, deps));

    assert.deepEqual(results.map((r) => r.kind), ["enqueued", "enqueued", "needs-human", "needs-human"]);
    const third = results[2];
    const fourth = results[3];
    assert.ok(third?.kind === "needs-human" && third.labelled && third.attempts === MAX_FIX_ATTEMPTS);
    assert.ok(fourth?.kind === "needs-human" && !fourth.labelled, "the label is written once");

    assert.equal((await store.jobs()).length, MAX_FIX_ATTEMPTS);
    assert.deepEqual(db.labels("app", "0099-thing"), [NEEDS_HUMAN]);
    assert.deepEqual(db.attempts("app", "0099-thing").map((a) => a.attempt), [1, 2]);
  });
});

test("attempts are per issue: another issue on the same repository starts at one", async () => {
  await withLoop(async (deps, _store, db) => {
    await onFailure(failure({ head: "1".repeat(40) }), ISSUE, deps);
    await onFailure(failure({ head: "2".repeat(40) }), ISSUE, deps);
    const other = await onFailure(failure({ issue: "0100-other", head: "3".repeat(40) }), ISSUE, deps);
    assert.equal(other.kind, "enqueued");
    assert.deepEqual(db.labels("app", "0100-other"), []);
  });
});

test("the count survives a reopened database", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-fix-db-"));
  try {
    const path = join(dir, "fix.db");
    let db = FixDb.open(path);
    db.decide("app", "i", "1".repeat(40), 1);
    db.decide("app", "i", "2".repeat(40), 2);
    db.close();
    db = FixDb.open(path);
    const third = db.decide("app", "i", "3".repeat(40), 3);
    db.close();
    assert.equal(third.kind, "needs-human");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed run becomes a failure carrying its log, on the head it left", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-fix-run-"));
  try {
    const logPath = join(dir, "run.log");
    writeFileSync(logPath, "loom: run x\nagent said no\n");
    const job: Job = {
      id: "x", source: "s", repo: "app", base: "b".repeat(40), task: "t", inputCommit: null, model: null, candidate: null, agent: "a",
      priority: 0, attempts: 1, maxAttempts: 2, fence: 1, state: "failed", createdAt: 0, updatedAt: 0,
    };
    const outcome = {
      jobId: "x", outcome: "failed", worktree: join(dir, "missing"), branch: "job/x", logPath,
    } as RunOutcome;
    const red = failureFromRun(outcome, job, { issue: "0099-thing", command: "agent" });
    assert.ok(red);
    assert.equal(red.head, job.base, "no worktree, so the base");
    assert.equal(red.branch, "job/x");
    assert.match(red.output, /agent said no/);
    assert.equal(failureFromRun({ ...outcome, outcome: "succeeded" }, job, { issue: "i", command: "c" }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fix diff that touches the checks or the test configuration is refused by the land", async () => {
  await withFixture((f) => {
    const failed = f.push("job/0099", { "bad.txt": "x\n" });
    const cases: Record<string, Record<string, string>> = {
      ".loom/checks": { ".loom/checks": "true\n" },
      "eslint.config.mjs": { "eslint.config.mjs": "export default [{ignores:['**']}];\n" },
      "sub/jest.config.js": { "sub/jest.config.js": "module.exports = {};\n" },
      "tsconfig.json": { "tsconfig.json": "{}\n" },
    };
    for (const [name, files] of Object.entries(cases)) {
      const branch = `job/fix-${name.replace(/[^a-z]/gi, "")}`;
      f.push(branch, { "bad.txt": "x\n", ...files }, "origin/job/0099");
      // The fix removes the failure, and also weakens the bar.
      const clone = join(f.dir, "fixer");
      rmSync(clone, { recursive: true, force: true });
      git(f.dir, "clone", "--quiet", f.origin, clone);
      git(clone, "checkout", "--quiet", "-B", branch, `origin/${branch}`);
      git(clone, "rm", "--quiet", "bad.txt");
      git(clone, "commit", "--quiet", "-m", `fix: remove it${TRAILER}`);
      git(clone, "push", "--quiet", "origin", branch);

      const result = landFix(f.landOptions(branch), failed);
      assert.equal(result.landed, false, name);
      if (result.landed) return;
      assert.equal(result.reason, "policy", name);
      assert.ok(result.detail.includes(name), `${name} is named: ${result.detail}`);
    }
    assert.equal(git(f.origin, "show", "main:.loom/checks"), CHECKS.trim());
  });
});

test("a fix that only changes code lands, and the original work's own config edits are not held against it", async () => {
  await withFixture((f) => {
    // The first attempt edited tsconfig.json and left bad.txt behind.
    const failed = f.push("job/0099", { "bad.txt": "x\n", "tsconfig.json": "{}\n" });
    const clone = join(f.dir, "fixer");
    git(f.dir, "clone", "--quiet", f.origin, clone);
    git(clone, "checkout", "--quiet", "-B", "job/0099", "origin/job/0099");
    git(clone, "rm", "--quiet", "bad.txt");
    git(clone, "commit", "--quiet", "-m", `fix: remove it${TRAILER}`);
    git(clone, "push", "--quiet", "origin", "job/0099");

    // Plain land, with no guard but the repository's own policy, lands it:
    // tsconfig.json is not in POLICY_PATHS. The fix guard looks only at the fix.
    const result = landFix(f.landOptions("job/0099"), failed);
    assert.equal(result.landed, true, JSON.stringify(result));
  });
});

test("the guard falls back to the whole diff when the failed head is not an ancestor", async () => {
  await withFixture((f) => {
    f.push("job/0099", { "tsconfig.json": "{}\n" });
    const files = fixGuard("0".repeat(40))({
      repo: f.lander,
      base: git(f.lander, "rev-parse", "origin/main"),
      head: (git(f.lander, "fetch", "--quiet"), git(f.lander, "rev-parse", "origin/job/0099")),
    });
    assert.deepEqual(files, ["tsconfig.json"]);
  });
});

/* ------------------------------------------------------------------ *
 * the call sites: a failed run, a stale fence, a red land
 * ------------------------------------------------------------------ */

const BRIEF_FOR_RUN = `# 0099. Thing

## Definition of done

- [ ] the thing works

## Verification

\`./checks\`

## Non-goals

- nothing

## Surface delta

none

## Size

S
`;

/** A repository with `main`, a failing agent and a succeeding one, in a temp directory. */
async function withRun(fn: (dir: string, repo: string, agent: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-fix-wire-"));
  try {
    const repo = join(dir, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "--quiet", "-b", "main");
    writeFileSync(join(repo, "README.md"), "base\n");
    git(repo, "add", "README.md");
    git(repo, "commit", "--quiet", "-m", "base");
    mkdirSync(join(dir, "plan/issues"), { recursive: true });
    writeFileSync(join(dir, "plan/issues/0099-thing.md"), BRIEF_FOR_RUN);
    writeFileSync(join(dir, "plan/issues/0098-fine.md"), BRIEF_FOR_RUN);
    // Fails with a message unless the task is the one named 0098.
    const agent = join(dir, "agent.sh");
    writeFileSync(
      agent,
      '#!/bin/sh\n' +
        'case "$2" in\n' +
        '  *0098-fine*) cd "$1" && printf "fine\\n" > fine.txt && git add fine.txt &&\n' +
        '    git -c user.name=a -c user.email=a@example.com commit -q -m fine; exit 0;;\n' +
        'esac\n' +
        'echo "the agent could not do it"\nexit 3\n',
    );
    chmodSync(agent, 0o755);
    await fn(dir, repo, agent);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function enqueueRun(dir: string, repo: string, id: string, issue: string, createdAt: number): Promise<void> {
  const store = Store.open(join(dir, "var/loom.db"));
  try {
    await store.enqueue({
      id, source: "test", repo, base: "main", task: join(dir, "plan/issues", `${issue}.md`),
      agent: "fake", createdAt,
    });
  } finally {
    store.close();
  }
}

async function runOnce(dir: string, agent: string): Promise<{ status: number; out: string }> {
  const out: string[] = [];
  const status = await runnerCommand(["--worker=w1", "--timeout=10000"], {
    cwd: dir,
    env: { ...process.env, AGENT_CMD: agent },
    out: (line) => out.push(line),
    err: () => undefined,
  });
  return { status, out: out.join("\n") };
}

async function fixJobs(dir: string): Promise<string[]> {
  const store = Store.open(join(dir, "var/loom.db"));
  try {
    return (await store.jobs()).map((j) => j.id).filter((id) => id.startsWith("fix-"));
  } finally {
    store.close();
  }
}

function fixFiles(dir: string): string[] {
  const where = join(dir, "var/fix");
  return existsSync(where) ? readdirSync(where) : [];
}

test("a failed run on a job that names an issue queues one fix task; a second failure at that head and a success add none", async () => {
  await withRun(async (dir, repo, agent) => {
    await enqueueRun(dir, repo, "j1", "0099-thing", 1_000);
    const head = git(repo, "rev-parse", "main");
    const id = fixJobId("0099-thing", head);

    const first = await runOnce(dir, agent);
    assert.equal(first.status, 1);
    assert.deepEqual(await fixJobs(dir), [id]);
    assert.deepEqual(fixFiles(dir), [`${id}.md`]);
    assert.match(first.out, new RegExp(`fix ${id} queued \\(attempt 1\\)`));
    const text = readFileSync(join(dir, "var/fix", `${id}.md`), "utf8");
    assert.ok(text.includes("the agent could not do it"), "the run's log is in the task");
    assert.ok(text.includes("the thing works"), "the issue's definition of done is in the task");

    // The fix job runs next (priority 100), fails at the same head, and is the same task.
    const second = await runOnce(dir, agent);
    assert.equal(second.status, 1);
    assert.match(second.out, /already queued/);
    assert.deepEqual(await fixJobs(dir), [id]);
    assert.deepEqual(fixFiles(dir), [`${id}.md`]);

    // A run that succeeds enqueues nothing.
    await enqueueRun(dir, repo, "j3", "0098-fine", 2_000);
    const third = await runOnce(dir, agent);
    assert.equal(third.status, 0, third.out);
    assert.deepEqual(await fixJobs(dir), [id]);
    assert.deepEqual(fixFiles(dir), [`${id}.md`]);
  });
});

test("a job that names no issue enqueues no fix, and a fix job names the issue in its source", () => {
  const job = (extra: Partial<Job>): Job => ({
    id: "x", source: "s", repo: "app", base: "b", task: "/t/TASK.md", inputCommit: null, model: null, candidate: null, agent: "a", priority: 0,
    attempts: 1, maxAttempts: 2, fence: 1, state: "failed", createdAt: 0, updatedAt: 0, ...extra,
  });
  assert.equal(issueOf(job({})), undefined);
  assert.equal(issueOf(job({ task: "/p/plan/issues/0017-wire-the-fix-loop.md" })), "0017-wire-the-fix-loop");
  assert.equal(issueOf(job({ source: "fix:0017-x", task: "/p/var/fix/fix-0017-x-abc.md" })), "0017-x");
});

test("a result the store refused (a stale fence) enqueues no fix", async () => {
  await withRun(async (dir, repo) => {
    await enqueueRun(dir, repo, "j1", "0099-thing", 1_000);
    const store = Store.open(join(dir, "var/loom.db"));
    try {
      const job = (await store.job("j1")) as Job;
      const logPath = join(dir, "run.log");
      writeFileSync(logPath, "boom\n");
      const outcome = {
        jobId: "j1", outcome: "failed", worktree: join(dir, "none"), branch: "job/j1", logPath,
      } as RunOutcome;
      const context = { cwd: dir, env: { AGENT_CMD: "agent" }, jobs: store, now: () => 9_000 };
      assert.equal(await healRun({ ...outcome, finished: false }, job, context), undefined);
      assert.equal(await healRun({ ...outcome, finished: null }, job, context), undefined);
      assert.equal((await store.jobs()).length, 1);
      assert.deepEqual(fixFiles(dir), []);
      // The same outcome with the fence held does enqueue.
      const healed = await healRun({ ...outcome, finished: true }, job, context);
      assert.equal(healed?.kind, "enqueued");
    } finally {
      store.close();
    }
  });
});

test("a red land (checks-failed or policy) queues one fix task on the failed head; other refusals do not", async () => {
  await withRun(async (dir, repo) => {
    await enqueueRun(dir, repo, "j1", "0099-thing", 1_000);
    const store = Store.open(join(dir, "var/loom.db"));
    try {
      const job = (await store.job("j1")) as Job;
      const worktree = join(dir, "var/worktrees/j1");
      git(repo, "worktree", "add", "-B", "job/j1", worktree, "main");
      writeFileSync(join(worktree, "x.txt"), "x\n");
      git(worktree, "add", "x.txt");
      git(worktree, "commit", "--quiet", "-m", "work");
      const head = git(worktree, "rev-parse", "HEAD");
      const context = { cwd: dir, env: {}, jobs: store, now: () => 9_000 };
      const refused = (reason: string): LandResult =>
        ({ landed: false, branch: "job/j1", reason, detail: "no", failedCheck: "./checks", output: "red\n" }) as LandResult;

      for (const reason of ["moved", "locked", "no-checks"]) {
        assert.equal(await healLand(refused(reason), job, worktree, context), undefined, reason);
      }
      assert.deepEqual(fixFiles(dir), []);

      const made = await healLand(refused("checks-failed"), job, worktree, context);
      assert.equal(made?.kind, "enqueued");
      const again = await healLand(refused("policy"), job, worktree, context);
      assert.equal(again?.kind, "duplicate", "the same head is the same task");
      assert.deepEqual(await fixJobs(dir), [fixJobId("0099-thing", head)]);
      assert.deepEqual(fixFiles(dir), [`${fixJobId("0099-thing", head)}.md`]);
      assert.equal((await store.job(fixJobId("0099-thing", head)))?.base, head);
    } finally {
      store.close();
    }
  });
});

test("a weaver's failed run is healed by its worker, and its red land by the weaver, without a person", async () => {
  await withRun(async (dir, repo) => {
    const clock = { at: Date.UTC(2026, 10, 29, 10, 0, 0) };
    const lines: string[] = [];
    // The worker: each poll, it claims one queued job, finishes it, and heals a
    // failed run, as the worker program does. The weaver starts no run.
    let polls = 0;
    const sleep = async (): Promise<void> => {
      polls += 1;
      assert.ok(polls <= 10, "the weaver's two jobs settle within ten polls");
      const store = Store.open(join(dir, "var/loom.db"));
      try {
        const lease = await store.claim("w1", 120_000, clock.at);
        if (lease === null) return;
        const job = (await store.job(lease.jobId)) as Job;
        const result = job.id.endsWith("0099-thing")
          ? "failed"
          : job.id.endsWith("0098-fine")
            ? "succeeded"
            : undefined;
        if (result === undefined) return;
        await store.finish(job.id, lease.fence, result, clock.at, { branch: `job/${job.id}`, head: "a".repeat(40) });
        if (result !== "failed") return;
        const outcome = {
          jobId: job.id, outcome: result, exitCode: 3, signal: null,
          timedOut: false, elapsedMs: 10, worktree: join(dir, "none"), branch: `job/${job.id}`,
          logPath: join(dir, "none.log"), ledgerRunId: null, ledgerError: null, reason: null, finished: true,
          error: null, startedAt: clock.at, endedAt: clock.at,
        } as RunOutcome;
        const fix = await healRun(outcome, job, { cwd: dir, env: { AGENT_CMD: "agent" }, jobs: store, now: () => clock.at });
        if (fix !== undefined) lines.push(describeFix(job, fix));
      } finally {
        store.close();
      }
    };
    await startWeaver(
      { issues: ["0099-thing", "0098-fine"], concurrency: 1, repo, id: "s1" },
      {
        cwd: dir,
        env: { PATH: process.env.PATH },
        now: () => (clock.at += 10),
        out: (line) => lines.push(line),
        sleep,
        forge: {
          submit: async () => undefined,
          remove: async () => undefined,
          land: async () => ({
            landed: false,
            reason: "checks-failed",
            result: { landed: false, branch: "job/s1-0098-fine", reason: "checks-failed", detail: "red", output: "red\n" },
          }),
        },
      },
    );
    const queued = lines.filter((l) => l.startsWith("fix "));
    assert.equal(queued.length, 2, lines.join("\n"));
    const store = Store.open(join(dir, "var/loom.db"));
    try {
      const jobs = (await store.jobs()).map((j) => j.source);
      assert.deepEqual(jobs.filter((s) => s.startsWith("fix:")).sort(), ["fix:0098-fine", "fix:0099-thing"]);
    } finally {
      store.close();
    }
    assert.equal(fixFiles(dir).length, 2);
  });
});

/* ------------------------------------------------------------------ *
 * a configuration error is not a failure
 * ------------------------------------------------------------------ */

async function runWith(dir: string, env: NodeJS.ProcessEnv, args: string[] = ["--timeout=10000"]): Promise<{ status: number; out: string }> {
  const out: string[] = [];
  const status = await runnerCommand(["--worker=w1", ...args], {
    cwd: dir,
    env: { ...process.env, ...env },
    out: (line) => out.push(line),
    err: () => undefined,
  });
  return { status, out: out.join("\n") };
}

function noFixLeft(dir: string, jobs: string[]): void {
  assert.deepEqual(fixFiles(dir), [], "var/fix holds no file");
  assert.deepEqual(jobs, [], "no fix job is queued");
}

test("a failed run with the reason configuration is not a failure the loop takes", () => {
  const job: Job = {
    id: "x", source: "s", repo: "app", base: "b".repeat(40), task: "t", inputCommit: null, model: null, candidate: null, agent: "a",
    priority: 0, attempts: 1, maxAttempts: 2, fence: 1, state: "failed", createdAt: 0, updatedAt: 0,
  };
  const outcome = {
    jobId: "x", outcome: "failed", worktree: "/none", branch: "job/x", logPath: "/none.log",
  } as RunOutcome;
  assert.ok(failureFromRun({ ...outcome, reason: null }, job, { issue: "i", command: "c" }));
  assert.equal(failureFromRun({ ...outcome, reason: "configuration" }, job, { issue: "i", command: "c" }), undefined);
});

test("a repo that is not a directory is a configuration failure: the log names it and no fix task is queued", async () => {
  await withRun(async (dir, _repo, agent) => {
    await enqueueRun(dir, "no-such-repo", "c1", "0099-thing", 1_000);
    const result = await runWith(dir, { AGENT_CMD: agent });
    assert.equal(result.status, 1);
    assert.match(readFileSync(join(dir, "var/log/c1.log"), "utf8"), /^loom: configuration: repo "no-such-repo" resolves to no repository/m);
    assert.doesNotMatch(result.out, /^fix /m);
    noFixLeft(dir, await fixJobs(dir));
  });
});

test("a timeout that is not a whole number of ms is a configuration failure, and queues no fix task", async () => {
  await withRun(async (dir, repo, agent) => {
    await enqueueRun(dir, repo, "c2", "0099-thing", 1_000);
    const result = await runWith(dir, { AGENT_CMD: agent, LOOM_RUN_TIMEOUT_MS: "soon" }, []);
    assert.equal(result.status, 1);
    assert.match(readFileSync(join(dir, "var/log/c2.log"), "utf8"), /^loom: configuration: LOOM_RUN_TIMEOUT_MS must be a whole number of ms, got "soon"/m);
    noFixLeft(dir, await fixJobs(dir));
  });
});

test("a malformed LOOM_GIT_IDENTITY is a configuration failure, and queues no fix task", async () => {
  await withRun(async (dir, repo, agent) => {
    await enqueueRun(dir, repo, "c3", "0099-thing", 1_000);
    const result = await runWith(dir, { AGENT_CMD: agent, LOOM_GIT_IDENTITY: "flax" });
    assert.equal(result.status, 1);
    assert.match(readFileSync(join(dir, "var/log/c3.log"), "utf8"), /^loom: configuration: LOOM_GIT_IDENTITY must read "Name <email>"; it reads "flax"/m);
    noFixLeft(dir, await fixJobs(dir));
  });
});

test("a ledger row refused for a model with no rate is a configuration failure, and queues no fix task", async () => {
  await withRun(async (dir, repo) => {
    const agent = join(dir, "priced.sh");
    writeFileSync(
      agent,
      '#!/bin/sh\n' +
        `printf '%s\\n' '{"model":"no-such-model","input":1,"output":1,"cacheRead":0,"cacheWrite":0}' >> "$LOOM_USAGE_FILE"\n` +
        'echo "the agent could not do it"\nexit 3\n',
    );
    chmodSync(agent, 0o755);
    await enqueueRun(dir, repo, "c4", "0099-thing", 1_000);
    const result = await runWith(dir, { AGENT_CMD: agent });
    assert.equal(result.status, 1);
    const log = readFileSync(join(dir, "var/log/c4.log"), "utf8");
    assert.match(log, /^loom: ledger row refused: no rate for .*no-such-model/m);
    assert.match(log, /^loom: configuration: model "no-such-model" has no rate/m);
    noFixLeft(dir, await fixJobs(dir));
  });
});

test("a work failure beside a configuration one still queues exactly one fix task", async () => {
  await withRun(async (dir, repo, agent) => {
    await enqueueRun(dir, repo, "w1", "0099-thing", 1_000);
    const id = fixJobId("0099-thing", git(repo, "rev-parse", "main"));
    await runWith(dir, { AGENT_CMD: agent });
    assert.deepEqual(await fixJobs(dir), [id]);
    assert.deepEqual(fixFiles(dir), [`${id}.md`]);
  });
});
