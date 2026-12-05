// SPDX-License-Identifier: LicenseRef-Proprietary
// 0096: a thread in `waiting` starts once its blockers have landed
// (`JOB-waiting-starts`). Before this, `decide` gave no action for a `waiting`
// thread and no command moved one to `ready`, so an issue handed in with
// `loom approve` was never worked.
//
// The first three cases are one view each. The fourth runs the whole way: a
// real repository, a temporary store, `loom approve`, and two passes of the
// tick with a stand-in agent. Nothing in this file moves a thread to `ready`
// by hand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { approveCommand } from "../src/approve.ts";
import { decide, open } from "../src/core/index.ts";
import type { Action, Job, Thread, View } from "../src/core/index.ts";
import { Store } from "../src/store.ts";
import { DEFAULT_THREADS_DB, tickCommand } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";

const MODEL = "deepseek/deepseek-v4.1-flash-1017";
const TARGET = "app";
const COMMIT = "a".repeat(40);
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  LOOM_MODEL: MODEL,
  LOOM_MODELS_ALLOWED: MODEL,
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

/** One brief, approved, waiting on the ids it names. */
function brief(id: string, blockedBy: readonly string[]): string {
  return [
    "---",
    `id: ${id}`,
    `blocked-by: [${blockedBy.join(", ")}]`,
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

/* ------------------------------------------------------------------ *
 * The view: one thread, its blockers, and the day's limits.
 * ------------------------------------------------------------------ */

/** A thread opened as `loom approve` opens one: `waiting`, at `COMMIT`. */
function waiting(issue: string, state: Thread["state"] = "waiting"): Thread {
  const opened = open({
    target: TARGET,
    issue,
    inputCommit: COMMIT,
    model: MODEL,
    budgetMicroUsd: 5_000_000,
    budgetAttempts: 2,
    state,
    createdAt: NOW,
  });
  if (!opened.ok) throw new Error(opened.message);
  return opened.thread;
}

/** The view the three one-thread cases decide from. */
function viewOf(
  threads: readonly Thread[],
  blockedBy: readonly string[],
  limits: { spentTodayMicroUsd?: number; dayCapMicroUsd?: number } = {},
): View {
  return {
    approved: [
      {
        id: threads[0]?.issue ?? "0002",
        target: TARGET,
        task: `plan/issues/${threads[0]?.issue ?? "0002"}.md`,
        blockedBy,
        priority: 0,
        commit: COMMIT,
        model: MODEL,
      },
    ],
    threads,
    jobs: [] as Job[],
    leases: [],
    main: "b".repeat(40),
    spentTodayMicroUsd: limits.spentTodayMicroUsd ?? 0,
    dayCapMicroUsd: limits.dayCapMicroUsd ?? 50_000_000,
    models: [MODEL],
  };
}

test("a waiting thread with no blockers gets one enqueue", () => {
  const actions = decide(viewOf([waiting("0002")], []), NOW);
  assert.deepEqual(
    actions.map((action) => [action.kind, (action as { job?: string }).job]),
    [["enqueue", "0002-1"]],
    "the waiting thread is started, as a ready one would be",
  );
});

test("a waiting thread whose blocker has not landed gets no action", () => {
  const blocker = waiting("0001");
  const behind = waiting("0002");
  const actions = decide(viewOf([behind], ["0001"]), NOW);
  assert.deepEqual(actions, [], "nothing is started behind a blocker");

  // The blocker's own thread exists as an approved issue, and it is not
  // `landed`: it is still work, and the issue behind it waits.
  const both: View = {
    ...viewOf([behind], ["0001"]),
    threads: [blocker, behind],
    approved: [
      {
        id: blocker.issue,
        target: TARGET,
        task: `plan/issues/${blocker.issue}.md`,
        blockedBy: [],
        priority: 0,
        commit: COMMIT,
        model: MODEL,
      },
      {
        id: behind.issue,
        target: TARGET,
        task: `plan/issues/${behind.issue}.md`,
        blockedBy: ["0001"],
        priority: 0,
        commit: COMMIT,
        model: MODEL,
      },
    ],
  };
  assert.deepEqual(
    decide(both, NOW).map((action) => (action as { issue?: string }).issue),
    [blocker.issue],
    "only the thread whose blockers have landed is started",
  );
});

test("a waiting thread gets no enqueue once the day's spend reached its cap", () => {
  const actions = decide(
    viewOf([waiting("0002")], [], { spentTodayMicroUsd: 25_000_000, dayCapMicroUsd: 25_000_000 }),
    NOW,
  );
  assert.equal(
    actions.some((action: Action) => action.kind === "enqueue"),
    false,
    "the cap holds a waiting thread as it holds a ready one",
  );
});

/* ------------------------------------------------------------------ *
 * The whole way: approve, then two passes of the tick.
 * ------------------------------------------------------------------ */

test("loom approve and two passes of the tick start the issue with a stand-in agent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-decide-waiting-"));
  try {
    const origin = join(dir, "origin.git");
    git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
    const seed = join(dir, "seed");
    git(dir, ["clone", "--quiet", origin, seed]);
    mkdirSync(join(seed, "plan", "issues"), { recursive: true });
    writeFileSync(join(seed, "plan", "issues", "0002.md"), brief("0002", []));
    writeFileSync(join(seed, "README.md"), "app\n");
    git(seed, ["add", "-A"]);
    git(seed, ["commit", "--quiet", "-m", "chore: seed"]);
    git(seed, ["push", "--quiet", "origin", "main"]);

    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const clone = join(home, "var", "repos", "app");
    mkdirSync(dirname(clone), { recursive: true });
    // A bare clone, as the deploy has: a non-bare clone has `main` checked
    // out, and git refuses to fetch into a branch that is (GETTING-STARTED.md).
    git(dir, ["clone", "--quiet", "--bare", origin, clone]);
    git(clone, ["config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*"]);

    // The owner hands the issue in. This is the only write the case makes to
    // the thread record; nothing here moves it to `ready`.
    const approved = await approveCommand(["--repo=app", "--issue=plan/issues/0002.md"], {
      cwd: home,
      env: ENV,
      now: () => NOW,
      out: () => undefined,
      err: (line) => {
        throw new Error(line);
      },
    });
    assert.equal(approved, 0, "loom approve opened the thread");

    const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
    try {
      assert.equal(threads.get(TARGET, "0002")?.state, "waiting", "the thread opens waiting");
    } finally {
      threads.close();
    }

    const lines: string[] = [];
    const pass = async (): Promise<{ lines: string[]; code: number; errs: string[] }> => {
      lines.length = 0;
      const errs: string[] = [];
      const code = await tickCommand(["--repo=app"], {
        cwd: home,
        env: ENV,
        now: () => NOW,
        out: (line) => lines.push(line),
        err: (line) => errs.push(line),
      });
      return { lines: [...lines], code, errs };
    };

    const first = await pass();
    assert.equal(first.code, 0, first.errs.join("; "));
    assert.deepEqual(
      first.lines.map((line) => line.split(" ")[0]?.replace(/:$/, "")),
      ["enqueue"],
      "the first pass starts the waiting thread",
    );

    // The stand-in agent: the job the pass queued is what it would have run.
    const jobs = Store.open(join(home, "var", "loom.db"));
    try {
      const job = await jobs.job("0002-1");
      assert.notEqual(job, undefined, "the job the pass queued exists");
      assert.equal(job?.state, "queued");
    } finally {
      jobs.close();
    }

    // A second pass: the attempt is live, so it is not started again.
    const second = await pass();
    assert.equal(second.code, 0, second.errs.join("; "));
    assert.deepEqual(second.lines, [], "one live job for each thread");

    const after = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
    try {
      const thread = after.get(TARGET, "0002");
      assert.equal(thread?.state, "running", "the tick made the move to ready and started it");
      assert.deepEqual(thread?.attempts, ["0002-1"]);
    } finally {
      after.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
