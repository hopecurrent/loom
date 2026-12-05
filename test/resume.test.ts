// SPDX-License-Identifier: LicenseRef-Proprietary
// 0100: `loom resume` starts a stopped issue again (`JOB-resume`). The verb
// moves one thread from `parked` back to `ready`, through the store's own
// `release` transition; the next pass then queues an attempt for it. It refuses
// a thread that is not parked, a thread the owner withdrew, and an issue id the
// store does not hold.
//
// Every case builds a real repository and a real thread record, because the verb
// resolves `--repo=NAME` against the desk and writes to the record. The first
// case runs one pass of the tick over the resumed thread, and the pass is what
// queues the job: `loom resume` itself never queues one. The pass runs no agent
// at all, because a pass hands the job to a worker and never runs it; the job
// the pass writes to the store is the stand-in, and it is what this case reads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { RESUME_USAGE, resumeCommand } from "../src/approve.ts";
import type { Action, Thread } from "../src/core/index.ts";
import { Store } from "../src/store.ts";
import { DEFAULT_THREADS_DB, tick } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const MODEL = ALLOWED;
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const REASON = "the owner fixed the cause";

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

/** The one issue every case resumes. */
const ISSUE = "0002-a-brief";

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

/** One brief, approved, waiting on nothing. */
function brief(id: string): string {
  return [
    "---",
    `id: ${id}`,
    "blocked-by: []",
    "approved: 2026-12-05",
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
  /** The clone `--repo=app` resolves to, under the home directory. */
  repo: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** The commit `main` holds. */
  main: string;
  /** The thread, as the record holds it now. */
  threadOf: (issue?: string) => Thread | undefined;
  /** Every event of the issue's thread, in order. */
  events: () => Array<{ transition: string; toState: string }>;
  /** Park the issue's thread, the way the loop does when it stops the work. */
  park: (reason?: string) => void;
  /** The ids of the jobs the job store holds. */
  jobs: () => Promise<string[]>;
  /** The actions one pass of the tick returns. */
  pass: () => Promise<Action[]>;
  run: (args?: readonly string[]) => Promise<{ lines: string[]; errs: string[]; code: number }>;
}

/**
 * A temporary repository with the issue approved, and a home whose thread
 * record holds its thread. The clone has an origin, so the tick's fetch has a
 * remote to fetch from and the thread's file is approved at `main`.
 */
function withStore(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-resume-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", `${ISSUE}.md`), brief(ISSUE));
      writeFileSync(join(seed, "README.md"), "app\n");
      git(seed, ["add", "-A"]);
      git(seed, ["commit", "--quiet", "-m", "chore(plan): one approved issue"]);
      git(seed, ["push", "--quiet", "origin", "main"]);

      const home = join(dir, "home");
      mkdirSync(home, { recursive: true });
      const repo = join(home, "var", "repos", "app");
      mkdirSync(dirname(repo), { recursive: true });
      git(dir, ["clone", "--quiet", origin, repo]);
      const main = git(repo, ["rev-parse", "main"]);

      const path = join(home, DEFAULT_THREADS_DB);
      const withThreads = <T>(body: (threads: ThreadStore) => T): T => {
        const threads = ThreadStore.open(path);
        try {
          return body(threads);
        } finally {
          threads.close();
        }
      };

      // The thread `loom approve` opens: waiting, at `main`'s commit.
      const opened = withThreads((threads) =>
        threads.create({
          target: "app",
          issue: ISSUE,
          inputCommit: main,
          model: MODEL,
          budgetMicroUsd: 5_000_000,
          budgetAttempts: 2,
          createdAt: NOW,
        }),
      );
      assert.ok(opened.ok, "the fixture's thread is opened");

      const park = (reason = "the owner stopped it"): void => {
        withThreads((threads) => {
          const parked = threads.park("app", ISSUE, NOW, reason);
          assert.ok(parked.ok, parked.ok ? "" : parked.message);
        });
      };

      const threadOf: Fixture["threadOf"] = (issue = ISSUE) =>
        withThreads((threads) => threads.get("app", issue));

      const jobs: Fixture["jobs"] = async () => {
        const store = Store.open(join(home, "var", "loom.db"));
        try {
          return (await store.jobs()).map((job) => job.id);
        } finally {
          store.close();
        }
      };

      const pass: Fixture["pass"] = async () => {
        return (await tick(["--repo=app"], {
          cwd: home,
          env: ENV,
          now: () => NOW,
          out: () => undefined,
          err: (line) => {
            throw new Error(line);
          },
          main,
        })).actions;
      };

      const run: Fixture["run"] = async (args = [`--repo=app`, `--issue=${ISSUE}`]) => {
        const lines: string[] = [];
        const errs: string[] = [];
        const code = await resumeCommand(args, {
          cwd: home,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: (line) => errs.push(line),
        });
        return { lines, errs, code };
      };

      await fn({
        repo,
        home,
        main,
        threadOf,
        events: () => withThreads((threads) => threads.events("app", ISSUE)),
        park,
        jobs,
        pass,
        run,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "a parked thread becomes ready, and the next pass queues a job for it",
  withStore(async (f) => {
    f.park();
    assert.equal(f.threadOf()?.state, "parked");

    // The pass says nothing about a parked thread: `decide` leaves it alone.
    const before = await f.pass();
    assert.deepEqual(
      before.filter((action) => "issue" in action && action.issue === ISSUE),
      [],
      "a parked thread is out of the loop",
    );
    assert.deepEqual(await f.jobs(), [], "and no job was queued for it");

    const result = await f.run([`--repo=app`, `--issue=${ISSUE}`, `--reason=${REASON}`]);
    assert.equal(result.code, 0, result.errs.join("\n"));
    assert.equal(result.lines.length, 1, "one line");
    assert.match(result.lines[0] ?? "", /app/);
    assert.match(result.lines[0] ?? "", new RegExp(ISSUE));
    assert.match(result.lines[0] ?? "", /ready/);

    const thread = f.threadOf();
    assert.equal(thread?.state, "ready");
    assert.equal(thread?.reason, REASON, "the resume wrote the owner's reason");
    assert.equal(f.events().at(-1)?.transition, "release");
    assert.equal(f.events().at(-1)?.toState, "ready");

    // One pass over the resumed thread: the job it queues is the next attempt.
    await f.pass();
    assert.deepEqual(await f.jobs(), [`${ISSUE}-1`], "the pass queued the attempt");
    assert.equal(f.threadOf()?.state, "running", "and the thread now runs it");
  }),
);

test(
  "a refusal: the thread is not parked, and the record is left as it was",
  withStore(async (f) => {
    const thread = f.threadOf();
    assert.equal(thread?.state, "waiting", "the fixture's thread has not started");
    const result = await f.run();
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /waiting/);
    assert.deepEqual(f.threadOf(), thread, "a refused call changes no row");
  }),
);

test(
  "a refusal: the issue was withdrawn, and the record is left as it was",
  withStore(async (f) => {
    f.park(`${ISSUE} is no longer approved: the owner read the brief again`);
    const thread = f.threadOf();
    const result = await f.run();
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /no longer approved/);
    assert.deepEqual(f.threadOf(), thread, "a refused call changes no row");
  }),
);

test(
  "a refusal: no thread exists, and the record is left as it was",
  withStore(async (f) => {
    const thread = f.threadOf();
    const result = await f.run(["--repo=app", "--issue=0099-absent"]);
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /no thread for 0099-absent/);
    assert.deepEqual(f.threadOf(), thread);
    assert.equal(f.threadOf("0099-absent"), undefined, "no row was written for it");
  }),
);

test(
  "misuse: a missing --issue exits 2 with the usage line and changes no row",
  withStore(async (f) => {
    f.park();
    const thread = f.threadOf();
    for (const args of [["--repo=app"], ["--repo=app", `--issue=${ISSUE}`, "positional"]]) {
      const result = await f.run(args);
      assert.equal(result.code, 2, args.join(" "));
      assert.deepEqual(result.errs, [RESUME_USAGE], args.join(" "));
    }
    assert.deepEqual(f.threadOf(), thread);
  }),
);
