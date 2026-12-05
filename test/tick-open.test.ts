// SPDX-License-Identifier: LicenseRef-Proprietary
// 0077: the tick applies `open-thread` and `enqueue`. The thread is opened
// before the pass by `openApprovedThread`, the write `loom approve` makes
// (`JOB-approved-from-store`), and the pass queues its job. A tick stopped
// after the thread is written leaves a state the next tick completes. Every
// case builds a real repository with a real `main`, because the issues' text
// and their commit are read from git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
import type { Action, Thread } from "../src/core/index.ts";
import type { tick } from "../src/tick.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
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

/** One brief, approved or not, waiting on the ids it names. */
function brief(id: string, blockedBy: readonly string[], approved: string | null): string {
  const front = [`id: ${id}`, `blocked-by: [${blockedBy.join(", ")}]`];
  if (approved !== null) front.push(`approved: ${approved}`);
  return ["---", ...front, "---", `# ${id}`, "", "## Definition of done", "", "it works", ""].join(
    "\n",
  );
}

/** Approved, and waiting on nothing. */
const A = "0002-a-brief";
/** Not approved: it is never worked. */
const B = "0003-b-brief";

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
 * A temporary repository with `A` approved and `B` not, and a home directory
 * for the stores. The clone has an origin, so the tick's fetch has a remote to
 * fetch from.
 */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-open-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", `${A}.md`), brief(A, [], "2026-12-03"));
      writeFileSync(join(seed, "plan", "issues", `${B}.md`), brief(B, [], null));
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

      await fn({
        repo: clone,
        home,
        main: git(clone, ["rev-parse", "main"]),
        run,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The kinds of the lines one pass printed, in order. */
function kinds(lines: readonly string[]): string[] {
  return lines.map((line) => line.split(" ")[0] ?? "");
}

/** Every thread on the target, as `[issue, state]`. */
function states(home: string): [string, string][] {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    return threads.all().map((thread) => [thread.issue, thread.state]);
  } finally {
    threads.close();
  }
}

/** What one thread holds now. */
function threadOf(home: string, issue: string): Thread | undefined {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    return threads.get("app", issue);
  } finally {
    threads.close();
  }
}

/**
 * Make one thread `ready`, as `makeReady` does: `decide` starts the first
 * attempt of a `ready` thread, and a thread it has just opened is `waiting`.
 * The loop makes the move with the core's own transition, so this is the core's
 * rule and not a shortcut around it.
 */
function makeReady(home: string, issue: string, now: number = NOW): void {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    const moved = threads.makeReady("app", issue, now);
    assert.equal(moved.ok, true, moved.ok ? "" : moved.message);
  } finally {
    threads.close();
  }
}

/**
 * Open the thread the tick reads, as `loom approve` does: state `waiting`, the
 * commit the issue was approved at, and the model the deployment allows.
 */
function openThread(home: string, main: string): Thread {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    return openApprovedThread(threads, {
      target: "app",
      issue: A,
      inputCommit: main,
      model: issueModel([ALLOWED], ALLOWED),
      createdAt: NOW,
    });
  } finally {
    threads.close();
  }
}

test(
  "a thread the owner handed in becomes a job on the pass after it is opened",
  withRepo(async (f) => {
    const opened = openThread(f.home, f.main);
    assert.equal(opened.state, "waiting", "an opened thread starts no attempt");
    assert.equal(
      opened.inputCommit,
      f.main,
      "the thread starts from the commit the issue was approved at",
    );
    assert.equal(opened.model, issueModel([ALLOWED], ALLOWED));

    makeReady(f.home, A);
    const second = await f.run({ main: f.main });
    assert.equal(second.code, 0);
    assert.deepEqual(kinds(second.lines), ["enqueue"]);

    const jobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      const queued = await jobs.job(`${A}-1`);
      assert.notEqual(queued, undefined, "the second tick queued the attempt");
      assert.equal(queued?.state, "queued");
      assert.equal(queued?.inputCommit, f.main, "the job names the thread's input commit (0062)");
      assert.equal(queued?.model, issueModel([ALLOWED], ALLOWED), "and its model (0063)");
      assert.equal(
        queued?.task,
        `plan/issues/${A}.md`,
        "the task is the issue's file inside the repository",
      );
    } finally {
      jobs.close();
    }

    const started = threadOf(f.home, A);
    assert.equal(started?.state, "running");
    assert.deepEqual(started?.attempts, [`${A}-1`]);

    // A third pass has nothing to do: the attempt is live.
    const third = await f.run({ main: f.main });
    assert.deepEqual(third.lines, []);
  }),
);

test(
  "a tick that stops before the thread's attempt is queued leaves a state the next tick completes",
  withRepo(async (f) => {
    const first = openThread(f.home, f.main);
    assert.equal(first.state, "waiting");

    // What a stop before the job leaves: the thread is in the store, and no job
    // names it. The next pass reads exactly that state.
    assert.deepEqual(states(f.home), [[A, "waiting"]]);
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      assert.deepEqual(await jobs.jobs(), [], "no job names the waiting thread");
    } finally {
      jobs.close();
    }

    // A `waiting` thread with no blocker left is started by the pass itself
    // (`JOB-waiting-starts`), so the pair a stop left behind is completed.
    const second = await f.run({ main: f.main });
    assert.equal(second.code, 0);
    assert.deepEqual(kinds(second.lines), ["enqueue"], "the next tick completes the pair");
    assert.equal(threadOf(f.home, A)?.state, "running");
    const after = Store.open(join(f.home, "var", "loom.db"));
    try {
      assert.equal((await after.jobs()).length, 1);
    } finally {
      after.close();
    }
  }),
);

test(
  "a second open writes no second thread, and the pass still queues the job",
  withRepo(async (f) => {
    // The thread is open and no job names it, as a stop before the job leaves
    // it. Running that `open-thread` again writes nothing, and the pass queues
    // the job the stop left out.
    openThread(f.home, f.main);
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    const open: Action = {
      kind: "open-thread",
      target: "app",
      issue: A,
      inputCommit: f.main,
      model: issueModel([ALLOWED], ALLOWED),
      reason: "again",
    };
    try {
      await applyAction(open, {
        repo: f.repo,
        base: "main",
        now: NOW,
        env: ENV,
        cwd: f.home,
        threads,
        jobs,
      });
      assert.equal(threads.all("app").length, 1, "a second open writes no second thread");
    } finally {
      jobs.close();
      threads.close();
    }

    makeReady(f.home, A);
    const next = await f.run({ main: f.main });
    assert.deepEqual(kinds(next.lines), ["enqueue"]);
  }),
);

test(
  "a next attempt takes its task text from fixTaskText",
  withRepo(async (f) => {
    // The first attempt runs and ends red, as a run's result leaves it.
    openThread(f.home, f.main);
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      threads.makeReady("app", A, NOW);
      const started = threads.start("app", A, NOW, `${A}-1`, issueModel([ALLOWED], ALLOWED));
      assert.equal(started.ok, true);
      const failed = threads.fail("app", A, NOW, "the run left no candidate");
      assert.equal(failed.ok, true);
    } finally {
      threads.close();
    }

    const second = await f.run({ main: f.main });
    assert.deepEqual(kinds(second.lines), ["enqueue"]);

    const taskPath = resolve(f.home, "var", "fix", `${A}-2.md`);
    assert.ok(existsSync(taskPath), `the next attempt's task is written at ${taskPath}`);
    const text = readFileSync(taskPath, "utf8");
    assert.match(text, /^# Fix 0002-a-brief: attempt 2 of 2/);
    assert.match(text, /no candidate/, "it carries what the previous attempt ended with");

    const jobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      const queued = await jobs.job(`${A}-2`);
      assert.equal(queued?.task, taskPath, "the job reads the fix task");
      assert.equal(queued?.inputCommit, null, "a next attempt names no input commit (JOB-next-attempt-input)");
    } finally {
      jobs.close();
    }
  }),
);
