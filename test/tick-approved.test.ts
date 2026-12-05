// SPDX-License-Identifier: LicenseRef-Proprietary
// 0091: the tick starts work only for an issue that has a thread
// (`JOB-approved-from-store`). The approved list the tick decides from is the
// threads still in the loop, not a scan of `plan/issues` at `main`: a file with
// an `approved:` date and no thread is work the owner never handed in, or work
// that was done before the tick existed, and it is opened no second time.
//
// Every case builds a real repository with a real `main` and a real origin,
// because the tick fetches, and the thread's own `blocked-by` is read from its
// input commit with `git show`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Store } from "../src/store.ts";
import {
  DEFAULT_THREADS_DB,
  issueModel,
  openApprovedThread,
  tickCommand,
} from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Job, Thread } from "../src/core/index.ts";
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

/**
 * One brief. `approved` is the date it carries, or `null` for a file with no
 * `approved:` line; `priority` is written only when the case names one.
 */
function brief(
  id: string,
  blockedBy: readonly string[],
  approved: string | null,
  priority?: number,
): string {
  const front = [`id: ${id}`, `blocked-by: [${blockedBy.join(", ")}]`];
  if (priority !== undefined) front.push(`priority: ${priority}`);
  if (approved !== null) front.push(`approved: ${approved}`);
  return ["---", ...front, "---", `# ${id}`, "", "## Definition of done", "", "it works", ""].join(
    "\n",
  );
}

/** Approved on `main`, and never handed to the tick: it has no thread. */
const OLD = "0002-worked-before-the-tick";
/** Handed in with `loom approve`, and waiting on nothing. */
const A = "0003-handed-in";
/** Handed in, and waiting on `A`. */
const B = "0004-waits-on-the-handed-in";

interface Fixture {
  /** The clone the tick reads: `--repo=app` resolves to it. */
  repo: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** The commit `main` holds. */
  main: string;
  /** Open a thread the way `loom approve` does: `waiting`, at `main`. */
  approve: (issue: string) => Thread;
  /** Make one thread `ready`, as a person's move does. */
  makeReady: (issue: string) => void;
  /** A land's commit: the state a blocker is in once the gate pushed it. */
  land: (issue: string) => void;
  /** The owner takes the approval back before it lands, as `loom withdraw` does. */
  withdraw: (issue: string) => void;
  run: (extra?: Parameters<typeof tick>[1]) => Promise<{ lines: string[]; code: number }>;
}

/**
 * A temporary repository whose `main` holds three approved issues, and a home
 * directory for the stores. The clone has an origin, so the tick's fetch has a
 * remote to fetch from.
 */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-approved-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", `${OLD}.md`), brief(OLD, [], "2026-12-03"));
      writeFileSync(join(seed, "plan", "issues", `${A}.md`), brief(A, [], "2026-12-03", 1));
      writeFileSync(join(seed, "plan", "issues", `${B}.md`), brief(B, [A], "2026-12-03"));
      writeFileSync(join(seed, "README.md"), "app\n");
      git(seed, ["add", "-A"]);
      git(seed, ["commit", "--quiet", "-m", "chore: seed"]);
      git(seed, ["push", "--quiet", "origin", "main"]);

      const home = join(dir, "home");
      mkdirSync(home, { recursive: true });
      const clone = join(home, "var", "repos", "app");
      mkdirSync(dirname(clone), { recursive: true });
      git(dir, ["clone", "--quiet", "origin", clone]);
      const main = git(clone, ["rev-parse", "main"]);

      const threads = (fn: (db: ThreadStore) => void): void => {
        const db = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
        try {
          fn(db);
        } finally {
          db.close();
        }
      };

      const approve = (issue: string): Thread => openFor(home, issue, main);
      const makeReady = (issue: string): void => {
        threads((db) => {
          const moved = db.makeReady("app", issue, NOW);
          assert.equal(moved.ok, true, moved.ok ? "" : moved.message);
        });
      };
      const land = (issue: string): void => {
        threads((db) => {
          // The moves a run's green result and the gate's land make, through
          // the store's own transitions.
          if (db.get("app", issue)?.state === "running") {
            const succeeded = db.succeed("app", issue, NOW, {
              branch: `job/${issue}`,
              head: "e".repeat(40),
            });
            assert.equal(succeeded.ok, true, succeeded.ok ? "" : succeeded.message);
          }
          const landed = db.land("app", issue, NOW, "f".repeat(40));
          assert.equal(landed.ok, true, landed.ok ? "" : landed.message);
        });
      };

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

      const withdraw = (issue: string): void => {
        threads((db) => {
          const parked = db.park("app", issue, NOW, `${issue} is no longer approved`);
          assert.equal(parked.ok, true, parked.ok ? "" : parked.message);
        });
      };

      await fn({ repo: clone, home, main, approve, makeReady, land, withdraw, run });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The kinds of the lines one pass printed, in order. */
function kinds(lines: readonly string[]): string[] {
  return lines.map((line) => line.split(" ")[0] ?? "");
}

/** Open the thread record, for one write. */
function openHome(home: string): ThreadStore {
  return ThreadStore.open(join(home, DEFAULT_THREADS_DB));
}

/** Open one thread the way `loom approve` does. */
function openFor(home: string, issue: string, main: string): Thread {
  const db = openHome(home);
  try {
    return openApprovedThread(db, {
      target: "app",
      issue,
      inputCommit: main,
      model: issueModel([ALLOWED], ALLOWED),
      createdAt: NOW,
    });
  } finally {
    db.close();
  }
}

/** What one thread holds now. */
function threadOf(home: string, issue: string): Thread | undefined {
  const db = openHome(home);
  try {
    return db.get("app", issue);
  } finally {
    db.close();
  }
}

/** The jobs the store holds, in id order. */
async function jobsOf(home: string): Promise<Job[]> {
  const jobs = Store.open(join(home, "var", "loom.db"));
  try {
    const all = await jobs.jobs();
    return all.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } finally {
    jobs.close();
  }
}

test(
  "a file on main with an approved date and no thread gives no action",
  withRepo(async (f) => {
    // Every issue in the repository is approved at `main`, and not one of them
    // has been handed in. The scan this replaces printed `open-thread` for the
    // first of them.
    const pass = await f.run({ main: f.main });
    assert.equal(pass.code, 0);
    assert.deepEqual(pass.lines, [], "an approved file with no thread is not worked");
    assert.deepEqual((await jobsOf(f.home)).map((job) => [job.id, job.state]), []);
    const db = openHome(f.home);
    try {
      assert.deepEqual(db.all(), [], "and no thread is opened for it");
    } finally {
      db.close();
    }
  }),
);

test(
  "a later tick queues an issue handed in with loom approve, once its blockers have landed",
  withRepo(async (f) => {
    // `A` is handed in and nothing blocks it; `B` waits on `A`.
    f.approve(A);
    f.approve(B);
    f.makeReady(A);
    f.makeReady(B);

    const first = await f.run({ main: f.main });
    assert.equal(first.code, 0);
    assert.deepEqual(kinds(first.lines), ["enqueue"], "only the issue that waits on nothing starts");
    assert.deepEqual((await jobsOf(f.home)).map((job) => job.id), [`${A}-1`]);
    assert.equal(threadOf(f.home, B)?.state, "ready", "the blocked issue waits for its blocker");

    // The blocker lands: the gate pushed its commit and the thread says so.
    f.land(A);
    assert.equal(threadOf(f.home, A)?.state, "landed");

    const second = await f.run({ main: f.main });
    assert.equal(second.code, 0);
    assert.deepEqual(kinds(second.lines), ["enqueue"], "the blocked issue starts after its blocker");
    const queued = (await jobsOf(f.home)).find((job) => job.id === `${B}-1`);
    assert.notEqual(queued, undefined, "the blocked issue's job is queued");
    assert.equal(queued?.state, "queued");

    // `OLD` is approved at `main` the whole time and is still not worked: the
    // approved list is the threads, and `OLD` has none.
    assert.equal(threadOf(f.home, OLD), undefined);
    const ids = (await jobsOf(f.home)).map((job) => job.id);
    assert.deepEqual(ids, [`${A}-1`, `${B}-1`], "and nothing else was queued");
  }),
);

test(
  "a thread reads its blocked-by and priority from its own input commit",
  withRepo(async (f) => {
    // The issue moves on `main` after the thread is opened: the priority falls
    // and `A` stops blocking it. The thread keeps what it was handed in with.
    f.approve(B);
    f.makeReady(B);
    const moved = join(f.repo, "plan", "issues", `${B}.md`);
    writeFileSync(moved, brief(B, [], "2026-12-03", 9));
    git(f.repo, ["add", "-A"]);
    git(f.repo, ["commit", "--quiet", "-m", "chore: the issue moves"]);
    // The move is made on the remote, where main lives (0099): the clone's own
    // main fetches from the remote's and is never a commit the remote lacks.
    git(f.repo, ["push", "--quiet", "origin", "main"]);
    const main = git(f.repo, ["rev-parse", "HEAD"]);

    const pass = await f.run({ main });
    assert.equal(pass.code, 0);
    const thread = threadOf(f.home, B);
    assert.equal(thread?.inputCommit, f.main, "the thread still runs from the commit it was opened at");
    // `A` has no thread, so a `blocked-by` read from the new file would start
    // the issue and one read from the thread's commit holds it.
    assert.deepEqual(pass.lines, [], "the blocker in the thread's own commit still holds it");
  }),
);

test(
  "a thread the owner withdrew is not worked, though its issue is still approved at main",
  withRepo(async (f) => {
    // `A` is handed in and made ready, and the owner takes it back before it
    // lands. The file keeps its `approved:` date on `main`, because the owner
    // withdrew a thread rather than editing the issue.
    f.approve(A);
    f.makeReady(A);
    f.withdraw(A);
    assert.equal(threadOf(f.home, A)?.state, "parked");

    const pass = await f.run({ main: f.main });
    assert.equal(pass.code, 0);
    assert.deepEqual(pass.lines, [], "a withdrawn thread is no work for the tick");
    assert.deepEqual((await jobsOf(f.home)).map((job) => job.id), [], "and no attempt is queued");
    assert.equal(threadOf(f.home, A)?.state, "parked", "the thread keeps the state it was given");
  }),
);
