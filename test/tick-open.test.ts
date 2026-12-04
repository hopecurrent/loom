// SPDX-License-Identifier: LicenseRef-Proprietary
// 0077: the tick applies `open-thread` and `enqueue`. The first pass over an
// approved issue opens its thread; the next pass, with the thread there, queues
// its job. A tick stopped after the thread is written leaves a state the next
// tick completes. Every case builds a real repository with a real `main`,
// because the approved issues and their commit are read from git.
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

test(
  "an approved issue becomes a thread on the first tick and a job on the second",
  withRepo(async (f) => {
    const first = await f.run({ main: f.main });
    assert.equal(first.code, 0);
    assert.deepEqual(kinds(first.lines), ["open-thread"]);

    const thread = threadOf(f.home, A);
    assert.notEqual(thread, undefined, "the first tick opened the thread");
    assert.equal(thread?.state, "waiting", "the tick that opens a thread starts no attempt");
    assert.equal(
      thread?.inputCommit,
      f.main,
      "the thread starts from the commit the issue was approved at",
    );
    assert.equal(thread?.model, issueModel([ALLOWED], ALLOWED));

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
  "a tick stopped after the open leaves a state the next tick completes",
  withRepo(async (f) => {
    const first = await f.run({ main: f.main });
    assert.deepEqual(kinds(first.lines), ["open-thread"]);

    // What a stop after `open-thread` leaves: the thread is in the store, and
    // no job names it. The next pass reads exactly that state.
    assert.deepEqual(states(f.home), [[A, "waiting"]]);
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      assert.deepEqual(await jobs.jobs(), [], "the stop came after the open and before the job");
    } finally {
      jobs.close();
    }

    makeReady(f.home, A);
    const second = await f.run({ main: f.main });
    assert.equal(second.code, 0);
    assert.deepEqual(kinds(second.lines), ["enqueue"], "the next tick completes the pair");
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
    // A pass stopped after `open-thread` wrote the thread and no job. Running
    // that `open-thread` again writes nothing, and the next tick queues the
    // job the stop left out.
    await f.run({ main: f.main });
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
    await f.run({ main: f.main });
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
    } finally {
      jobs.close();
    }
  }),
);
