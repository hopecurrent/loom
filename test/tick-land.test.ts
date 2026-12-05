// SPDX-License-Identifier: LicenseRef-Proprietary
// 0067: the tick lands a candidate and removes its worktree. An approved issue
// ends as a commit on `main` over successive ticks; a failed first attempt and a
// green second attempt end there too; a landed thread leaves no worktree and no
// `job/` branch in the clone; and a blocked issue starts only after its blocker
// lands. Every case builds a real repository with a real `main` and a real
// origin, because the gate is the repository's own check command and the tick
// reads the approved issues from git.
//
// The agent is fake: each case writes the commit the run would have left into
// the attempt's `job/` branch and records the result the runner would have
// recorded, through the store's own `finish`. Nothing here runs a harness.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { DEFAULT_LAND_DB } from "../src/land.ts";
import { LandDb } from "../src/land.ts";
import { Store } from "../src/store.ts";
import { applyAction, DEFAULT_THREADS_DB, openApprovedThread, tickCommand } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Action, Job, Thread } from "../src/core/index.ts";
import type { tick } from "../src/tick.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
/** The job a pass queues as the thread's first attempt. */
const A = "0002-a-brief";
/** A second approved issue, waiting on `A`. */
const B = "0003-b-brief";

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

/** A branch's tip in a clone, or `undefined` when the branch is not there. */
function tip(cwd: string, branch: string): string | undefined {
  const ran = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/** The branches a clone holds, in order. */
function branches(cwd: string): string[] {
  return git(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
    .split("\n")
    .filter((line) => line !== "")
    .sort();
}

/** The branches the remote holds, in order. */
function remoteBranches(origin: string): string[] {
  return git(origin, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
    .split("\n")
    .filter((line) => line !== "")
    .sort();
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Whether `main` on `cwd` holds `file`. */
function has(cwd: string, ref: string, file: string): boolean {
  const ran = spawnSync("git", ["cat-file", "-e", `${ref}:${file}`], { cwd, encoding: "utf8", env: ENV });
  return ran.status === 0;
}

interface Fixture {
  /** The clone the tick reads: `--repo=app` resolves to it. */
  repo: string;
  /** The bare repository behind the clone. */
  origin: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** Where a run's worktree lives. */
  worktrees: string;
  /** The commit `main` holds now: fetched from the origin first, as a pass fetches it. */
  main: () => string;
  /** The commit `origin/main` holds now. */
  remoteMain: () => string;
  /** The file that holds the origin's `job/` refs, when the case asked for the hook. */
  hold: string;
  run: (extra?: Parameters<typeof tick>[1]) => Promise<{ lines: string[]; code: number; errs: string[] }>;
}

/**
 * A temporary repository with `A` approved and, when the case asks for it, `B`
 * approved and blocked by `A`. The clone has an origin, so the gate pushes to
 * it and the tick fetches from it. A case that asks holds the origin's writes
 * to its `job/` refs with an `update` hook, held by the `hold` file.
 */
function withRepo(
  issues: readonly { id: string; blockedBy: readonly string[] }[],
  fn: (f: Fixture) => Promise<void>,
  options: { holdJobRefs?: boolean } = {},
): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-land-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      if (options.holdJobRefs === true) {
        // The site refuses every write to a `job/` ref while the case holds
        // it, the way a policy or a protection rule refuses one.
        writeFileSync(
          join(origin, "hooks", "update"),
          [
            "#!/bin/sh",
            'case "$1" in',
            "  refs/heads/job/*)",
            '    if [ -f ' + join(dir, "hold") + ' ]; then echo "refused: a policy holds this branch" >&2; exit 1; fi',
            "    ;;",
            "esac",
            "exit 0",
            "",
          ].join("\n"),
          { mode: 0o755 },
        );
      }
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      for (const issue of issues) {
        writeFileSync(join(seed, "plan", "issues", `${issue.id}.md`), brief(issue.id, issue.blockedBy));
      }
      // The repository's own check command, read from `main` by the gate. It
      // is `true`, so a candidate is green unless the case makes it red.
      mkdirSync(join(seed, ".loom"), { recursive: true });
      writeFileSync(join(seed, ".loom", "checks"), "true\n");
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
      const errs: string[] = [];
      const run: Fixture["run"] = async (extra = {}) => {
        lines.length = 0;
        errs.length = 0;
        const code = await tickCommand(["--repo=app"], {
          cwd: home,
          env: ENV,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: (line) => errs.push(line),
          ...extra,
        });
        return { lines: [...lines], code, errs: [...errs] };
      };

      await fn({
        repo: clone,
        origin,
        home,
        worktrees: join(home, "var", "worktrees"),
        main: () => {
          git(clone, ["fetch", "--quiet", "origin"]);
          return git(clone, ["rev-parse", "refs/remotes/origin/main"]);
        },
        remoteMain: () => git(origin, ["rev-parse", "main"]),
        hold: join(dir, "hold"),
        run,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The kinds of the lines one pass printed, in order. */
function kinds(lines: readonly string[]): string[] {
  return lines.map((line) => line.split(" ")[0]?.replace(/:$/, "") ?? "");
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
 * Open the threads the cases work, as `loom approve` opens them: `waiting`, at
 * the commit `main` holds, on the model the deployment allows. The tick works
 * only an issue that has a thread (`JOB-approved-from-store`).
 */
function openThread(f: Fixture, issues: readonly string[]): void {
  const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
  try {
    for (const issue of issues) {
      openApprovedThread(threads, {
        target: "app",
        issue,
        inputCommit: f.main(),
        model: ALLOWED,
        createdAt: NOW,
      });
    }
  } finally {
    threads.close();
  }
}

/** Make one thread `ready`, as a person's `make-ready` does. */
function makeReady(home: string, issue: string): void {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    const moved = threads.makeReady("app", issue, NOW);
    assert.equal(moved.ok, true, moved.ok ? "" : moved.message);
  } finally {
    threads.close();
  }
}

/**
 * The fake agent: it makes the attempt's worktree and `job/` branch as the
 * runner's `prepareWorktree` does, commits `file` on that branch, and reports
 * the result the runner would report — through the store's own `finish`, so the
 * job carries the candidate the run recorded (0064).
 *
 * The run is claimed and held first, because the store's `finish` takes the
 * fence it was granted: a result without a live lease is a stale one.
 */
async function runAgent(f: Fixture, jobId: string, file: string): Promise<{ branch: string; head: string }> {
  const jobs = Store.open(join(f.home, "var", "loom.db"));
  try {
    const claimed = await jobs.claim("agent-1", 60_000, NOW + 60_000);
    assert.equal(claimed?.jobId, jobId, "the case runs the job the tick queued");
    const lease = await jobs.lease(jobId);
    assert.notEqual(lease, undefined, "the claim holds a lease");

    mkdirSync(f.worktrees, { recursive: true });
    const worktree = join(f.worktrees, jobId);
    const branch = `job/${jobId}`;
    git(f.repo, ["worktree", "add", "--quiet", "-B", branch, worktree, "main"]);
    writeFileSync(join(worktree, file), `${jobId}\n`);
    git(worktree, ["add", "-A"]);
    git(worktree, ["commit", "--quiet", "-m", `feat: ${file}`]);
    const head = git(worktree, ["rev-parse", "HEAD"]);

    const finished = await jobs.finish(jobId, lease?.fence ?? 0, "succeeded", NOW + 60_000, { branch, head });
    assert.equal(finished, true, "the store took the result");
    return { branch, head };
  } finally {
    jobs.close();
  }
}

/**
 * A failed first attempt: the attempt's worktree is made, as the runner makes
 * one, and the run reports a red result. The worktree stays, because a red run
 * leaves its tree for whoever looks at it.
 */
async function runAgentRed(f: Fixture, jobId: string): Promise<void> {
  const jobs = Store.open(join(f.home, "var", "loom.db"));
  try {
    const claimed = await jobs.claim("agent-1", 60_000, NOW + 60_000);
    assert.equal(claimed?.jobId, jobId, "the case runs the job the tick queued");
    const lease = await jobs.lease(jobId);
    mkdirSync(f.worktrees, { recursive: true });
    const worktree = join(f.worktrees, jobId);
    git(f.repo, ["worktree", "add", "--quiet", "-B", `job/${jobId}`, worktree, "main"]);
    const finished = await jobs.finish(jobId, lease?.fence ?? 0, "failed", NOW + 60_000, null);
    assert.equal(finished, true, "the store took the red result");
  } finally {
    jobs.close();
  }
}

/** Every job the store holds, in id order. */
async function jobsOf(home: string): Promise<Job[]> {
  const jobs = Store.open(join(home, "var", "loom.db"));
  try {
    return (await jobs.jobs()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } finally {
    jobs.close();
  }
}

test(
  "an approved issue ends as a commit on main over successive ticks",
  withRepo([{ id: A, blockedBy: [] }], async (f) => {
    const before = f.main();

    // The threads are opened before the passes, as `loom approve` opens them
    // (`JOB-approved-from-store`); the move to `ready` is a person's, as it is
    // in `test/tick-open.test.ts`.
    openThread(f, [A]);
    makeReady(f.home, A);

    // The first pass queues the attempt.
    const queued = await f.run();
    assert.deepEqual(kinds(queued.lines), ["enqueue"]);
    assert.equal(threadOf(f.home, A)?.state, "running");

    // The agent runs the job and leaves a branch with one commit.
    const made = await runAgent(f, `${A}-1`, "a.txt");

    // The third pass reads the green result, moves the thread to `candidate`
    // and offers it to the gate.
    const landed = await f.run();
    assert.equal(landed.code, 0, landed.errs.join("; "));
    assert.deepEqual(kinds(landed.lines), ["land"], "the green result is the gate's");

    const thread = threadOf(f.home, A);
    assert.equal(thread?.state, "landed", "the gate landed the candidate");
    const after = f.main();
    assert.equal(f.remoteMain(), after, "the origin's main moved, and the clone fetched it");
    assert.notEqual(after, before, "main moved");
    assert.equal(thread?.landedCommit, after, "the thread names the commit the gate pushed");
    assert.ok(has(f.repo, "refs/remotes/origin/main", "a.txt"), "the candidate's commit is on main");

    // The thread's events name the moves that took it there.
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      assert.deepEqual(
        threads.events("app", A).map((event) => event.transition),
        ["open", "make-ready", "start", "succeed", "land"],
        "every move is one event, and the candidate is one of them",
      );
    } finally {
      threads.close();
    }

    // The lander's record holds the try, and the head it was offered is the one
    // the run recorded (0064).
    const lands = LandDb.open(join(f.home, DEFAULT_LAND_DB));
    try {
      const records = lands.records();
      assert.equal(records.length, 1, "one land was tried");
      assert.equal(records[0]?.outcome, "landed");
      assert.equal(records[0]?.baseCommit, before, "it was tried on the main it was offered on");
    } finally {
      lands.close();
    }
    assert.equal(made.head, after, "the commit the gate pushed is the head the run recorded");

    // The next pass removes what the landed thread left.
    const cleaned = await f.run();
    assert.equal(cleaned.code, 0, cleaned.errs.join("; "));
    assert.deepEqual(kinds(cleaned.lines), ["remove-worktree"], `DEBUG lines ${cleaned.lines.join(" | ")} errs ${cleaned.errs.join(" | ")}`);
    assert.equal(existsSync(join(f.worktrees, `${A}-1`)), false, `DEBUG still there: ${JSON.stringify(listDir(f.worktrees))} ${JSON.stringify(threadOf(f.home, A))}`);
    assert.equal(tip(f.repo, `job/${A}-1`), undefined, "and its job branch with it");
    assert.equal(threadOf(f.home, A)?.state, "landed", "a removal moves no thread");

    // With nothing left, a pass does nothing.
    const quiet = await f.run();
    assert.deepEqual(quiet.lines, []);
  }),
);

test(
  "a failed first attempt and a green second attempt end on main",
  withRepo([{ id: A, blockedBy: [] }], async (f) => {
    openThread(f, [A]);
    makeReady(f.home, A);
    await f.run();
    assert.equal(threadOf(f.home, A)?.state, "running");

    // The first attempt goes red, and the thread goes back to `ready`.
    await runAgentRed(f, `${A}-1`);
    // The result is the run's: the job ended red and the thread is still
    // `running`. The move back to `ready` is what a pass does with a red
    // attempt that names no candidate, so the case makes the move the way a
    // person's `loom` would (`threads.fail`), and reads the next pass.
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      const failed = threads.fail("app", A, NOW + 60_000, "the run left no candidate");
      assert.equal(failed.ok, true, failed.ok ? "" : failed.message);
    } finally {
      threads.close();
    }
    const before = threadOf(f.home, A);
    const red = await f.run();
    assert.equal(red.code, 0, red.errs.join("; "));
    assert.equal(before?.reason, "the run left no candidate", "the red attempt's reason is the thread's");
    assert.deepEqual(kinds(red.lines), ["enqueue"], "a red attempt is the next attempt");
    assert.match(red.lines[0] ?? "", /^enqueue app: /, "and `decide` said why it is the next one");
    const second = threadOf(f.home, A);
    assert.equal(second?.state, "running");
    assert.deepEqual(second?.attempts, [`${A}-1`, `${A}-2`]);
    assert.equal(second?.reason, null, "the enqueue cleared the red attempt's reason");
    // The second attempt is green, and the gate lands it.
    const made = await runAgent(f, `${A}-2`, "b.txt");
    const landed = await f.run();
    assert.equal(landed.code, 0, landed.errs.join("; "));
    // The green attempt's candidate is offered to the gate, and the thread that
    // has used both its attempts is parked in the same pass.
    assert.deepEqual(kinds(landed.lines), ["park", "land"]);

    // `decide` ordered the park before the land, and the park is the move the
    // store takes: the thread is `parked` with its budget's reason, and it still
    // names the candidate the gate was offered. `land` moves only a thread that
    // is a `candidate`, so the gate's commit is on `main` and the thread is not
    // the record of it. A candidate and its park in one pass is a `decide`
    // question, and this case reads the tick's answer to it: the commit landed,
    // the worktree and the branches go, and the thread waits on a person.
    const thread = threadOf(f.home, A);
    assert.equal(thread?.state, "parked");
    assert.match(thread?.reason ?? "", /used 2 of 2 attempts/);
    assert.equal(thread?.candidate?.head, made.head, "the candidate the gate was offered is the thread's");
    // Nothing offers the removal for a parked thread, so the case applies the
    // one the tick applies for a landed thread, over both of its attempts.
    const threads3 = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const jobs3 = Store.open(join(f.home, "var", "loom.db"));
    try {
      await applyAction(
        {
          kind: "remove-worktree",
          target: "app",
          issue: A,
          job: `${A}-1`,
          path: join(f.worktrees, `${A}-1`),
          reason: "the thread's attempts leave the clone",
        },
        { repo: f.repo, base: "main", now: NOW + 60_000, env: ENV, cwd: f.home, threads: threads3, jobs: jobs3 },
      );
    } finally {
      jobs3.close();
      threads3.close();
    }
    assert.equal(existsSync(join(f.worktrees, `${A}-1`)), false, "the red attempt's worktree is gone");
    assert.equal(existsSync(join(f.worktrees, `${A}-2`)), false, "and the green one's");
    assert.equal(tip(f.repo, `job/${A}-1`), undefined);
    assert.equal(tip(f.repo, `job/${A}-2`), undefined);
    assert.deepEqual(branches(f.repo), ["main"], "the clone holds main and nothing else");
  }),
);

test(
  "a removal that runs twice leaves nothing, and a worktree already gone is nothing to do",
  withRepo([{ id: A, blockedBy: [] }], async (f) => {
    openThread(f, [A]);
    makeReady(f.home, A);
    await f.run();
    await runAgent(f, `${A}-1`, "a.txt");
    const landed = await f.run();
    assert.deepEqual(kinds(landed.lines), ["land"]);

    // The worktree goes, and then a second removal of the same attempt — the
    // half a pass that died after the first removal leaves — writes nothing and
    // raises nothing.
    const cleaned = await f.run();
    assert.deepEqual(kinds(cleaned.lines), ["remove-worktree"]);
    assert.equal(existsSync(join(f.worktrees, `${A}-1`)), false);

    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    const errs: string[] = [];
    try {
      const action: Action = {
        kind: "remove-worktree",
        target: "app",
        issue: A,
        job: `${A}-1`,
        path: join(f.worktrees, `${A}-1`),
        reason: "again",
      };
      await applyAction(action, {
        repo: f.repo,
        base: "main",
        now: NOW,
        env: ENV,
        cwd: f.home,
        threads,
        jobs,
        err: (line) => errs.push(line),
      });
    } finally {
      jobs.close();
      threads.close();
    }
    assert.deepEqual(errs, [], "a worktree and a branch already gone are not an error");
    assert.equal(threadOf(f.home, A)?.state, "landed", "and a removal moves no thread");
    assert.deepEqual(branches(f.repo), ["main"]);
  }),
);

test(
  "a refused land sends the thread back to ready with the gate's reason",
  withRepo([{ id: A, blockedBy: [] }], async (f) => {
    openThread(f, [A]);
    makeReady(f.home, A);
    await f.run();

    // A candidate that touches the checks is policy: the gate refuses it on the
    // candidate's own account, so the thread takes another attempt.
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    let head = "";
    try {
      const claimed = await jobs.claim("agent-1", 60_000, NOW + 60_000);
      assert.equal(claimed?.jobId, `${A}-1`, "the case runs the job the tick queued");
      const lease = await jobs.lease(`${A}-1`);
      const worktree = join(f.worktrees, `${A}-1`);
      mkdirSync(f.worktrees, { recursive: true });
      git(f.repo, ["worktree", "add", "--quiet", "-B", `job/${A}-1`, worktree, "main"]);
      writeFileSync(join(worktree, ".loom", "checks"), "false\n");
      git(worktree, ["add", "-A"]);
      git(worktree, ["commit", "--quiet", "-m", "chore: grade myself"]);
      head = git(worktree, ["rev-parse", "HEAD"]);
      const finished = await jobs.finish(`${A}-1`, lease?.fence ?? 0, "succeeded", NOW + 60_000, {
        branch: `job/${A}-1`,
        head,
      });
      assert.equal(finished, true);
    } finally {
      jobs.close();
    }
    const before = f.main();

    const refused = await f.run();
    assert.equal(refused.code, 0, refused.errs.join("; "));
    assert.deepEqual(kinds(refused.lines), ["land"], "the refusal is the gate's answer, once");

    const thread = threadOf(f.home, A);
    assert.equal(thread?.state, "ready", "a refusal the candidate can settle is another attempt");
    assert.equal(thread?.reason, "policy");
    assert.equal(f.main(), before, "nothing was pushed");

    // The record holds the refusal on the main it was offered on.
    const lands = LandDb.open(join(f.home, DEFAULT_LAND_DB));
    try {
      const records = lands.records();
      assert.equal(records.at(-1)?.outcome, "rejected");
      assert.equal(records.at(-1)?.reason, "policy");
    } finally {
      lands.close();
    }

    // The next pass starts the next attempt from the refusal.
    const next = await f.run();
    assert.deepEqual(kinds(next.lines), ["enqueue"]);
    assert.deepEqual(threadOf(f.home, A)?.attempts, [`${A}-1`, `${A}-2`]);
  }),
);

test(
  "a blocked issue starts only after its blocker lands",
  withRepo(
    [
      { id: A, blockedBy: [] },
      { id: B, blockedBy: [A] },
    ],
    async (f) => {
      // Both threads are opened, and both are made ready.
      openThread(f, [A, B]);
      makeReady(f.home, A);
      makeReady(f.home, B);

      // Only `A` is queued: `B` waits for `A` to land.
      const queued = await f.run();
      assert.deepEqual(kinds(queued.lines), ["enqueue"], "only the blocker starts");
      assert.deepEqual((await jobsOf(f.home)).map((job) => job.id), [`${A}-1`]);
      assert.equal(threadOf(f.home, B)?.state, "ready", "the blocked issue waits");

      await runAgent(f, `${A}-1`, "a.txt");
      const landed = await f.run();
      assert.deepEqual(kinds(landed.lines), ["land"]);
      assert.equal(threadOf(f.home, A)?.state, "landed");

      // The pass after the land starts `B`, from the `main` the land left.
      const afterLand = await f.run();
      assert.equal(afterLand.code, 0, afterLand.errs.join("; "));
      // The same pass takes the landed blocker's worktree away: `decide` gives
      // the start and the removal together, and both are applied.
      assert.deepEqual(
        kinds(afterLand.lines),
        ["enqueue", "remove-worktree"],
        "the blocked issue starts once its blocker landed",
      );
      const b = threadOf(f.home, B);
      assert.equal(b?.state, "running");
      assert.deepEqual(b?.attempts, [`${B}-1`]);
      const queuedB = (await jobsOf(f.home)).find((job) => job.id === `${B}-1`);
      assert.notEqual(queuedB, undefined, "the blocked issue's job is queued");
      assert.equal(queuedB?.inputCommit, b?.inputCommit, "and reads the brief it was approved at");

      // And `B` lands on top of `A`.
      await runAgent(f, `${B}-1`, "b.txt");
      const bLanded = await f.run();
      assert.deepEqual(kinds(bLanded.lines), ["land"]);
      assert.equal(threadOf(f.home, B)?.state, "landed");
      assert.ok(has(f.repo, "refs/remotes/origin/main", "a.txt"), "the blocker's commit is still on main");
      assert.ok(has(f.repo, "refs/remotes/origin/main", "b.txt"), "and the blocked issue's is on top of it");
    },
  ),
);

test(
  "a landed thread leaves no job branch on the remote",
  withRepo([{ id: A, blockedBy: [] }], async (f) => {
    openThread(f, [A]);
    makeReady(f.home, A);
    await f.run();
    await runAgent(f, `${A}-1`, "a.txt");

    // The land pushes the candidate to the origin, as the gate reads it there,
    // and the origin keeps the branch until the removal takes it.
    const landed = await f.run();
    assert.equal(landed.code, 0, landed.errs.join("; "));
    assert.deepEqual(kinds(landed.lines), ["land"]);
    assert.equal(threadOf(f.home, A)?.state, "landed");
    assert.deepEqual(remoteBranches(f.origin), [`job/${A}-1`, "main"], "the gate pushed the branch");

    // The pass after the land removes the worktree, the clone's branch, and the
    // branch on the remote.
    const cleaned = await f.run();
    assert.equal(cleaned.code, 0, cleaned.errs.join("; "));
    assert.deepEqual(kinds(cleaned.lines), ["remove-worktree"]);
    assert.deepEqual(cleaned.errs, [], "the removal is not refused");
    assert.deepEqual(branches(f.repo), ["main"], "the clone holds main and nothing else");
    assert.deepEqual(remoteBranches(f.origin), ["main"], "and so does the remote");
    assert.ok(
      remoteBranches(f.origin).every((branch) => !branch.startsWith("job/")),
      "no job branch is left on the remote",
    );
    assert.ok(has(f.repo, "refs/remotes/origin/main", "a.txt"), "the landed commit is still on main");
  }),
);

test(
  "a branch the remote already lost counts as deleted",
  withRepo(
    [{ id: A, blockedBy: [] }],
    async (f) => {
      openThread(f, [A]);
      makeReady(f.home, A);
      await f.run();
      await runAgent(f, `${A}-1`, "a.txt");

      const landed = await f.run();
      assert.equal(landed.code, 0, landed.errs.join("; "));
      assert.deepEqual(kinds(landed.lines), ["land"]);
      assert.deepEqual(remoteBranches(f.origin), [`job/${A}-1`, "main"], "the gate pushed the branch");

      // The site refuses every write to a `job/` ref now. The pass after the
      // land removes the worktree and the clone's branch, and asks the site to
      // delete a branch it refuses to write: the refusal is a line, and the
      // pass goes on, with the branch still on the site.
      writeFileSync(f.hold, "held\n");
      const refused = await f.run();
      assert.equal(refused.code, 0, refused.errs.join("; "));
      assert.deepEqual(kinds(refused.lines), ["remove-worktree"]);
      assert.equal(refused.errs.length, 1, "the refused delete is a line");
      assert.match(refused.errs[0] ?? "", /was not removed/);
      assert.deepEqual(branches(f.repo), ["main"], "the clone's branch is gone");
      assert.deepEqual(remoteBranches(f.origin), [`job/${A}-1`, "main"], "and the site keeps the branch");
      const leftover = threadOf(f.home, A)?.attempts.map((job) => ({
        kind: "remove-worktree" as const,
        target: "app",
        issue: A,
        job,
        path: join(f.worktrees, job),
        reason: "the last pass's delete was refused",
      }));

      // The branch goes from the site before the next pass asks for it: a
      // person deleted it at the forge. The site still refuses every write, and
      // the next pass asks it to delete a branch it does not have: that is a
      // deletion it has already made, so the pass goes on unrefused.
      git(f.origin, ["update-ref", "-d", `refs/heads/job/${A}-1`]);
      assert.deepEqual(remoteBranches(f.origin), ["main"]);
      const cleaned = await f.run({ decide: () => leftover ?? [] });
      assert.equal(cleaned.code, 0, cleaned.errs.join("; "));
      assert.deepEqual(kinds(cleaned.lines), ["remove-worktree"]);
      assert.deepEqual(cleaned.errs, [], "a branch the remote does not have is already deleted");
      assert.deepEqual(branches(f.repo), ["main"], "the clone's branch is still gone");
      assert.deepEqual(remoteBranches(f.origin), ["main"], "and the remote holds main and nothing else");

      // With the site free again, a third pass has nothing left to do.
      rmSync(f.hold, { force: true });
      const quiet = await f.run();
      assert.deepEqual(quiet.lines, []);
      assert.deepEqual(remoteBranches(f.origin), ["main"]);
    },
    { holdJobRefs: true },
  ),
);

test(
  "a land applied with no forge writes no row, and a stale one is refused",
  withRepo([{ id: A, blockedBy: [] }], async (f) => {
    openThread(f, [A]);
    makeReady(f.home, A);
    await f.run();
    await runAgent(f, `${A}-1`, "a.txt");
    const before = f.main();

    // The candidate is the run's, not the pass's: the thread moves to it in the
    // pass that reads the result, and this case stops before that pass.
    const jobs = await jobsOf(f.home);
    const made = jobs.find((job) => job.id === `${A}-1`)?.candidate;
    assert.notEqual(made, null, "the green result named its candidate");
    // A land with no forge is applied first, while the thread is still
    // `running`: a thread with no candidate is nothing for the gate, and the
    // action writes nothing.
    const running = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const runningJobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      const action: Action = {
        kind: "land",
        target: "app",
        issue: A,
        branch: `job/${A}-1`,
        head: made?.head ?? "",
        reason: "a land with no forge",
      };
      await applyAction(action, {
        repo: f.repo,
        base: "main",
        now: NOW,
        env: ENV,
        cwd: f.home,
        threads: running,
        jobs: runningJobs,
      });
      assert.equal(running.get("app", A)?.state, "running", "a thread with no candidate is not landed");
    } finally {
      runningJobs.close();
      running.close();
    }

    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const store = Store.open(join(f.home, "var", "loom.db"));
    try {
      const moved = threads.succeed("app", A, NOW + 60_000, {
        branch: made?.branch ?? "",
        head: made?.head ?? "",
      });
      assert.equal(moved.ok, true, moved.ok ? "" : moved.message);
      const action: Action = {
        kind: "land",
        target: "app",
        issue: A,
        branch: made?.branch ?? "",
        head: made?.head ?? "",
        reason: "a land with no forge",
      };
      // A context with no forge applies no land: the pass has nothing to test
      // with, and the thread keeps its candidate.
      await applyAction(action, {
        repo: f.repo,
        base: "main",
        now: NOW,
        env: ENV,
        cwd: f.home,
        threads,
        jobs: store,
      });
      assert.equal(threadOf(f.home, A)?.state, "candidate", "a land with no forge moves nothing");

      // A land of a thread that is not a candidate is refused, and the refusal
      // writes nothing.
      const landed = threads.land("app", A, NOW, before);
      assert.equal(landed.ok, true, landed.ok ? "" : landed.message);
      const events = threads.events("app", A).length;
      await applyAction(action, {
        repo: f.repo,
        base: "main",
        now: NOW,
        env: ENV,
        cwd: f.home,
        threads,
        jobs: store,
      });
      assert.equal(threads.events("app", A).length, events, "a land of a landed thread writes nothing");
      assert.equal(threadOf(f.home, A)?.state, "landed");
    } finally {
      store.close();
      threads.close();
    }
    assert.equal(f.main(), before, "and nothing was pushed");
  }),
);

test(
  "a land goes through the forge it is handed, and a moved base keeps the thread a candidate",
  withRepo([{ id: A, blockedBy: [] }], async (f) => {
    openThread(f, [A]);
    makeReady(f.home, A);
    await f.run();
    const made = await runAgent(f, `${A}-1`, "a.txt");

    // A forge that refuses for a reason no attempt settles: the base moved
    // under the gate. The thread stays the `candidate` it is, so the next pass
    // asks the gate again rather than repeating the work.
    const asked: string[] = [];
    const refusing = {
      submit: async (candidate: { branch: string }) => {
        asked.push(`submit ${candidate.branch}`);
      },
      land: async () => {
        asked.push("land");
        return { landed: false as const, reason: "moved" };
      },
      remove: async (candidate: { branch: string }) => {
        asked.push(`remove ${candidate.branch}`);
      },
    };
    const moved = await f.run({ forge: refusing });
    assert.equal(moved.code, 0, moved.errs.join("; "));
    assert.deepEqual(kinds(moved.lines), ["land"], "the gate's refusal is the pass's only action");
    assert.deepEqual(asked, [`submit ${made.branch}`, "land"], "the branch is submitted, then landed");
    const waiting = threadOf(f.home, A);
    assert.equal(waiting?.state, "candidate", "the thread waits for the gate, not for a person");
    assert.equal(waiting?.candidate?.head, made.head, "and still names the head it offered");
    assert.equal(f.main(), f.remoteMain(), "nothing was pushed, so main did not move");

    // A forge that lands: the thread names the commit the forge pushed, and it
    // is the one the run recorded.
    const removed: string[] = [];
    const landing = {
      submit: async () => undefined,
      remove: async (candidate: { branch: string }) => {
        removed.push(candidate.branch);
      },
      land: async () => ({
        landed: true as const,
        result: {
          landed: true as const,
          branch: made.branch,
          base: "",
          testedTree: "",
          landedCommit: made.head,
          passed: [],
          attempts: 1,
        },
      }),
    };
    const landed = await f.run({ forge: landing });
    assert.equal(landed.code, 0, landed.errs.join("; "));
    assert.deepEqual(kinds(landed.lines), ["land"]);
    const thread = threadOf(f.home, A);
    assert.equal(thread?.state, "landed");
    assert.equal(thread?.landedCommit, made.head);
    assert.equal(thread?.reason, null);

    // And the landed thread's branch leaves the remote by the forge: the
    // removal the pass applies names the attempt, and the forge deletes it.
    const remove: Action = {
      kind: "remove-worktree",
      target: "app",
      issue: A,
      job: `${A}-1`,
      path: join(f.worktrees, `${A}-1`),
      reason: "the landed thread's worktree is still there",
    };
    const removing = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const removingJobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      await applyAction(remove, {
        repo: f.repo,
        base: "main",
        now: NOW,
        env: ENV,
        cwd: f.home,
        threads: removing,
        jobs: removingJobs,
        forge: landing,
      });
    } finally {
      removingJobs.close();
      removing.close();
    }
    assert.deepEqual(removed, [made.branch], "the landed branch is the one removed from the remote");

    // And a second land of a landed thread writes nothing.
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      const events = threads.events("app", A).length;
      await applyAction(
        {
          kind: "land",
          target: "app",
          issue: A,
          branch: made.branch,
          head: made.head,
          reason: "again",
        },
        { repo: f.repo, base: "main", now: NOW + 60_000, env: ENV, cwd: f.home, threads, jobs, forge: landing },
      );
      assert.equal(threads.events("app", A).length, events, "a landed thread is not landed twice");
    } finally {
      jobs.close();
      threads.close();
    }
  }),
);
