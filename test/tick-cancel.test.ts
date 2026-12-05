// SPDX-License-Identifier: LicenseRef-Proprietary
// 0078: the tick applies `cancel` and `reap`. A job whose issue lost its
// approval ends cancelled after one tick, and a lease past its deadline ends
// reaped after one tick. A tick stopped after either action leaves a state the
// next tick completes. Every case builds a real repository with a real `main`,
// because the approved issues and their commit are read from git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Store } from "../src/store.ts";
import {
  applyAction,
  DEFAULT_THREADS_DB,
  issueModel,
  openApprovedThread,
  tickCommand,
} from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Action, Job, Thread } from "../src/core/index.ts";
import type { tick } from "../src/tick.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
/** A moment past the deadline of the lease a case takes. */
const LATER = NOW + 120_000;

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

/** The one issue every case works. */
const A = "0002-a-brief";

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

/** One brief, approved or not. */
function brief(id: string, approved: string | null): string {
  const front = [`id: ${id}`, "blocked-by: []"];
  if (approved !== null) front.push(`approved: ${approved}`);
  return ["---", ...front, "---", `# ${id}`, "", "## Definition of done", "", "it works", ""].join(
    "\n",
  );
}

interface Fixture {
  /** The clone the tick reads: `--repo=app` resolves to it. */
  repo: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** The commit `main` holds. */
  main: string;
  /** Take the approval off the issue on `main`: one commit made outside the gate. */
  withdraw: () => string;
  run: (extra?: Parameters<typeof tick>[1]) => Promise<{ lines: string[]; code: number }>;
}

/**
 * A temporary repository with `A` approved, and a home directory for the
 * stores. The clone has an origin, so the tick's fetch has a remote to fetch
 * from.
 */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-cancel-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", `${A}.md`), brief(A, "2026-12-03"));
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

      // The owner takes the approval back on `main`: a commit made outside the
      // gate, which is the only thing that does. It is made in the clone and
      // pushed, because `main` is the remote's (0099): the clone's own main
      // follows the remote's, and a commit it held alone would stop the pass.
      const withdraw = (): string => {
        writeFileSync(join(clone, "plan", "issues", `${A}.md`), brief(A, null));
        git(clone, ["add", "-A"]);
        git(clone, ["commit", "--quiet", "-m", "chore: withdraw the approval"]);
        git(clone, ["push", "--quiet", "origin", "main"]);
        return git(clone, ["rev-parse", "HEAD"]);
      };

      await fn({ repo: clone, home, main: git(clone, ["rev-parse", "main"]), withdraw, run });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The kinds of the lines one pass printed, in order. A `reap` names no target. */
function kinds(lines: readonly string[]): string[] {
  return lines.map((line) => line.split(" ")[0]?.replace(/:$/, "") ?? "");
}

/** The one thread the cases work. */
function threadOf(home: string): Thread | undefined {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    return threads.get("app", A);
  } finally {
    threads.close();
  }
}

/** The job store, for the cases that read or hold a job. */
function jobsOf(home: string): Store {
  return Store.open(join(home, "var", "loom.db"));
}

/** The job the thread's one attempt names, as the store holds it now. */
async function attemptOf(home: string): Promise<{ job: Job | undefined; lease: boolean }> {
  const jobs = jobsOf(home);
  try {
    const thread = threadOf(home);
    const id = thread?.attempts.at(-1) ?? "";
    return { job: await jobs.job(id), lease: (await jobs.lease(id)) !== undefined };
  } finally {
    jobs.close();
  }
}

/**
 * Open the thread, as `loom approve` does, and run one attempt as a pass of the
 * tick does: `makeReady` moves it, and the pass queues the job and moves the
 * thread to `running`. The move is the core's own transition, so the state is
 * one the loop reaches and not one a shortcut wrote.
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
  const thread = threadOf(f.home);
  assert.equal(thread?.state, "running", "the pass moved the thread to running");
}

/**
 * One action applied the way a pass applies it, through the tick's own
 * `applyAction` and nothing else. A case that stops the tick part way uses it,
 * so the half it writes is the half the tick writes.
 */
async function applyOne(f: Fixture, action: Action, now: number = NOW): Promise<void> {
  const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
  const jobs = jobsOf(f.home);
  try {
    await applyAction(action, { repo: f.repo, base: "main", now, env: ENV, cwd: f.home, threads, jobs });
  } finally {
    jobs.close();
    threads.close();
  }
}

test(
  "a job whose issue lost its approval ends cancelled after one tick",
  withRepo(async (f) => {
    await started(f);
    const main = f.withdraw();

    const pass = await f.run({ main });
    assert.equal(pass.code, 0);
    assert.deepEqual(kinds(pass.lines), ["cancel", "park"], "decide's order, as it returned it");

    const { job, lease } = await attemptOf(f.home);
    assert.equal(job?.state, "cancelled", "the attempt is taken away");
    assert.equal(job?.fence, 1, "the cancel advanced the fence, so the holder's write is refused");
    assert.equal(lease, false, "and the lease went with it");

    // The cancelled attempt is over, so the thread has none live and takes the
    // cancel's reason; then the pass's second action parks it, and the park's
    // reason is the one the thread carries (0079).
    const thread = threadOf(f.home);
    assert.equal(thread?.state, "parked", "the park applied after the cancel");
    assert.equal(thread?.reason, `${A} is no longer approved`);
    assert.deepEqual(thread?.attempts, [`${A}-1`], "the cancelled attempt stays on the record");

    // The next pass reads a parked thread and gives nothing: the cancel was
    // applied once, and a parked thread is out of the loop until a person's word.
    const again = await f.run({ main });
    assert.deepEqual(again.lines, []);
    const after = await attemptOf(f.home);
    assert.equal(after.job?.fence, 1, "a stale cancel changes nothing");
  }),
);

test(
  "a lease past its deadline ends reaped after one tick",
  withRepo(async (f) => {
    await started(f);

    // A worker takes the attempt with a deadline at `NOW`.
    const jobs = jobsOf(f.home);
    try {
      const lease = await jobs.claim("worker-1", 0, NOW);
      assert.equal(lease?.jobId, `${A}-1`);
    } finally {
      jobs.close();
    }

    const pass = await f.run({ main: f.main, now: () => LATER });
    assert.equal(pass.code, 0);
    assert.deepEqual(kinds(pass.lines), ["reap"], "the only action a lost lease gives");

    const { job, lease } = await attemptOf(f.home);
    assert.equal(job?.state, "queued", "the attempt went back for another worker");
    assert.equal(job?.fence, 2, "the reap advanced the fence");
    assert.equal(lease, false, "and the expired lease is gone");

    const thread = threadOf(f.home);
    assert.equal(thread?.state, "ready", "the thread has no live attempt, so it may start another");
    assert.match(thread?.reason ?? "", /worker-1 was not held by/, "with the reaped lease in the reason");

    // The next pass starts the attempt the reap freed. The reaped job is
    // `queued` under the thread's attempt id again, so no new job is written:
    // the thread names the attempt it already has.
    const next = await f.run({ main: f.main, now: () => LATER });
    assert.equal(next.code, 0);
    assert.deepEqual(next.lines, [], "the attempt is already written, and waits for a worker");
    assert.equal(threadOf(f.home)?.state, "ready");
  }),
);

test(
  "a tick stopped after the cancel is completed by the next tick",
  withRepo(async (f) => {
    await started(f);
    const main = f.withdraw();

    // A stop after the cancel and before the park: the action is applied and
    // nothing else is, so the next pass finds the job already taken away and the
    // thread off it.
    await applyOne(f, {
      kind: "cancel",
      target: "app",
      issue: A,
      job: `${A}-1`,
      reason: `${A} is no longer approved`,
    });
    assert.equal((await attemptOf(f.home)).job?.state, "cancelled");


    const pass = await f.run({ main });
    assert.equal(pass.code, 0);
    assert.deepEqual(kinds(pass.lines), ["park"], "the cancel is the state the next pass reads");
    const { job } = await attemptOf(f.home);
    assert.equal(job?.state, "cancelled", "and the job stays cancelled");
    assert.equal(job?.fence, 1, "a second cancel of a terminal job changes no row");
  }),
);

test(
  "a tick stopped after the reap is completed by the next tick",
  withRepo(async (f) => {
    await started(f);
    const jobs = jobsOf(f.home);
    try {
      assert.notEqual(await jobs.claim("worker-1", 0, NOW), null);
    } finally {
      jobs.close();
    }

    // A stop after the reap and before the thread's move: the job is back in
    // the queue, and the thread still names it as its live attempt.
    await applyOne(f, { kind: "reap", job: `${A}-1`, reason: "0002-a-brief lost its lease" });
    assert.equal((await attemptOf(f.home)).job?.state, "queued", "the reap took the lease back");

    // The next pass reads that state and finishes the move: no second attempt
    // is started, because the job under the attempt's id is already written.
    const pass = await f.run({ main: f.main, now: () => LATER });
    assert.equal(pass.code, 0);
    assert.deepEqual(pass.lines, [], "the next pass starts no second attempt");
    assert.equal((await attemptOf(f.home)).job?.state, "queued");
  }),
);

test(
  "an applied cancel of a job that already ended leaves its thread alone",
  withRepo(async (f) => {
    await started(f);
    // The run's own result, refused by the fence: the job failed and the
    // thread, which never heard of it, still runs it.
    const jobs = jobsOf(f.home);
    try {
      const claimed = await jobs.claim("worker-1", 60_000, NOW);
      assert.notEqual(claimed, null);
      if (claimed === null) return;
      assert.equal(await jobs.finish(`${A}-1`, claimed.fence, "failed", NOW), true);
    } finally {
      jobs.close();
    }

    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const jobs2 = jobsOf(f.home);
    try {
      await applyAction(
        { kind: "cancel", target: "app", issue: A, job: `${A}-1`, reason: "stale" },
        {
          repo: f.repo,
          base: "main",
          now: NOW,
          env: ENV,
          cwd: f.home,
          threads,
          jobs: jobs2,
        },
      );
    } finally {
      jobs2.close();
      threads.close();
    }

    assert.equal(threadOf(f.home)?.state, "running", "a finished job's cancel moves no thread");
    assert.equal(threadOf(f.home)?.reason, null);
    const { job } = await attemptOf(f.home);
    assert.equal(job?.state, "failed", "and the job keeps the state its result gave it");
  }),
);

test("the thread the cancel case opens carries the model the deployment allows", () => {
  // The model `loom approve` opens the thread with, named here so a case that
  // reads the thread's model reads the same answer the command gives it.
  assert.equal(issueModel([ALLOWED], ALLOWED), ALLOWED);
});
