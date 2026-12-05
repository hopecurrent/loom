// SPDX-License-Identifier: Proprietary
// GATE-forge-choice: a repository names its merge step in `.loom/forge`, and a
// pass reads that word from the base branch's commit and from nowhere else.
//
// Every case builds a real repository with a real `main` and a real origin, and
// a temporary store under a temporary home, because a pass fetches, reads a
// commit, and lands a real branch. The `gh` command is a stand-in first on
// `PATH` that records every call, so a case can say which merge step ran: the
// local one never calls `gh`, and the GitHub one opens a pull request with it.
//
// The agent is fake: each case writes the commit the run would have left into
// the attempt's `job/` branch and records the result the runner would have
// recorded, through the store's own `finish`. Nothing here runs a harness.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { DEFAULT_LAND_DB, LandDb } from "../src/land.ts";
import { Store } from "../src/store.ts";
import { DEFAULT_THREADS_DB, openApprovedThread, tickCommand } from "../src/tick.ts";
import type { tick } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Thread } from "../src/core/index.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
/** The job a pass queues as the thread's first attempt. */
const A = "0002-a-brief";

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
// The test's git must answer about the repository it is told to work in, never
// about whatever repository the test runner itself was started from.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) {
  delete ENV[name];
}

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

interface StandIn {
  /** The directory to put first on `PATH`. */
  bin: string;
  /** Every `gh` call, one argument list per line, in order. */
  calls: () => string[][];
}

/**
 * A stand-in `gh`. It appends its arguments to a log, answers `pr list` with
 * the branch's open pull requests — the ones its own `pr create` opened —
 * answers `pr create` the way the site would, and answers `pr merge` and
 * `pr view` with a pull request still being checked.
 */
function standInGh(dir: string): StandIn {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "gh.log");
  const open = join(dir, "gh-open.json");
  writeFileSync(log, "");
  writeFileSync(open, "[]");
  const script = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const log = ${JSON.stringify(log)};
const open = ${JSON.stringify(open)};
const args = process.argv.slice(2);
appendFileSync(log, JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "list") {
  const head = args[args.indexOf("--head") + 1];
  const held = JSON.parse(readFileSync(open, "utf8"));
  process.stdout.write(JSON.stringify(held.filter((branch) => branch === head).map((branch, i) => ({ number: 100 + i }))));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  const head = args[args.indexOf("--head") + 1];
  const held = JSON.parse(readFileSync(open, "utf8"));
  held.push(head);
  writeFileSync(open, JSON.stringify(held));
  process.stdout.write("https://example.invalid/pull\\n");
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "merge") {
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "view") {
  process.stdout.write(
    JSON.stringify({
      state: "OPEN",
      mergedAt: null,
      url: "https://example.invalid/pull",
      statusCheckRollup: [],
    }),
  );
  process.exit(0);
}
process.stderr.write("stand-in gh: " + args.join(" ") + "\\n");
process.exit(1);
`;
  writeFileSync(join(bin, "gh"), script);
  chmodSync(join(bin, "gh"), 0o755);
  return {
    bin,
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as string[]),
  };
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
  gh: StandIn;
  /** The environment every pass and every git command here runs in. */
  env: NodeJS.ProcessEnv;
  /** The commit `main` holds now, fetched from the origin first, as a pass fetches it. */
  main: () => string;
  /** The commit `origin/main` holds now. */
  remoteMain: () => string;
  /**
   * Write one file on a branch and push it: how a case puts a `.loom/forge` on
   * `main` or on the job's branch. A branch that is not there starts at `main`.
   */
  commitFile: (ref: string, path: string, body: string) => string;
  /** One pass. `extra` reads what the view holds, for the test's own passes. */
  run: (extra?: Parameters<typeof tick>[1]) => Promise<{ lines: string[]; code: number; errs: string[] }>;
}

/**
 * A temporary repository with `A` approved, a temporary store, and a stand-in
 * `gh` first on `PATH`. The clone has an origin, so the gate pushes to it and
 * the pass fetches from it.
 */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-forge-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", `${A}.md`), brief(A));
      // The repository's own check command, read from `main` by the gate.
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

      const gh = standInGh(dir);
      const env: NodeJS.ProcessEnv = { ...ENV, PATH: `${gh.bin}:${ENV.PATH ?? ""}` };

      // The file is written in the seed clone and pushed, so it lives on the
      // origin and reaches the tick through the clone's own fetch.
      const commitFile = (ref: string, path: string, body: string): string => {
        git(seed, ["fetch", "--quiet", "origin"]);
        const there = spawnSync("git", ["rev-parse", "--verify", "--quiet", `origin/${ref}`], {
          cwd: seed,
          encoding: "utf8",
          env: ENV,
        });
        const start = there.status === 0 ? `origin/${ref}` : "origin/main";
        git(seed, ["checkout", "--quiet", "--force", "-B", ref, start]);
        mkdirSync(dirname(join(seed, path)), { recursive: true });
        writeFileSync(join(seed, path), body);
        git(seed, ["add", "-A"]);
        git(seed, ["commit", "--quiet", "-m", `chore: ${path}`]);
        const head = git(seed, ["rev-parse", "HEAD"]);
        git(seed, ["push", "--quiet", "--force", "origin", `${head}:refs/heads/${ref}`]);
        return head;
      };

      let lines: string[] = [];
      let errs: string[] = [];
      const run: Fixture["run"] = async (extra = {}) => {
        lines = [];
        errs = [];
        const code = await tickCommand(["--repo=app"], {
          cwd: home,
          env,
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
        gh,
        env,
        main: () => {
          git(clone, ["fetch", "--quiet", "origin"]);
          return git(clone, ["rev-parse", "refs/remotes/origin/main"]);
        },
        remoteMain: () => git(origin, ["rev-parse", "main"]),
        commitFile,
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
 * Open the thread the cases work, as `loom approve` opens it and a person makes
 * it ready: `waiting`, at the commit `main` holds, on the model the deployment
 * allows. The tick works only an issue that has a thread
 * (`JOB-approved-from-store`).
 */
function openThread(f: Fixture): void {
  const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
  try {
    openApprovedThread(threads, {
      target: "app",
      issue: A,
      inputCommit: f.main(),
      model: ALLOWED,
      createdAt: NOW,
    });
    const moved = threads.makeReady("app", A, NOW);
    assert.equal(moved.ok, true, moved.ok ? "" : moved.message);
  } finally {
    threads.close();
  }
}

/**
 * The fake agent: it makes the attempt's worktree and `job/` branch as the
 * runner's `prepareWorktree` does, commits one file on that branch, and reports
 * the result the runner would report — through the store's own `finish`. A
 * case's own last step before the run goes green is `before`, which is how a
 * case puts a `.loom/forge` in the candidate's own diff.
 */
async function runAgent(
  f: Fixture,
  jobId: string,
  file: string,
  before?: () => void,
): Promise<void> {
  const jobs = Store.open(join(f.home, "var", "loom.db"));
  try {
    // The lease is taken before the pass's clock and ends before it, so the
    // next pass at `NOW` finds the run over; the fence is checked against the
    // result's own time, which is the pass's.
    const claimed = await jobs.claim("agent-1", 60_000, NOW - 120_000);
    assert.equal(claimed?.jobId, jobId, "the case runs the job the pass queued");
    const lease = await jobs.lease(jobId);
    assert.notEqual(lease, undefined, "the claim holds a lease");

    mkdirSync(f.worktrees, { recursive: true });
    const worktree = join(f.worktrees, jobId);
    const branch = `job/${jobId}`;
    git(f.repo, ["worktree", "add", "--quiet", "-B", branch, worktree, "main"]);
    writeFileSync(join(worktree, file), `${jobId}\n`);
    git(worktree, ["add", "-A"]);
    git(worktree, ["commit", "--quiet", "-m", `feat: ${file}`]);
    before?.();
    const head = git(worktree, ["rev-parse", "HEAD"]);

    const finished = await jobs.finish(jobId, lease?.fence ?? 0, "succeeded", NOW, {
      branch,
      head,
    });
    assert.equal(finished, true, "the store took the result");
  } finally {
    jobs.close();
  }
}

/**
 * One candidate offered to the gate.
 *
 * A pass that lands is a pass that found the worktree of a green run on disk,
 * so the first pass is a test's own: it runs `decide` and applies nothing. The
 * record is then the agent's — the thread `candidate`, the job `succeeded` with
 * its branch and head — and the next pass, the one a case reads, is the pass
 * that offers the candidate to the gate.
 */
async function offer(f: Fixture, before?: () => void): Promise<void> {
  openThread(f);
  const planned = await f.run();
  assert.equal(planned.code, 0, planned.errs.join("; "));
  await runAgent(f, `${A}-1`, "a.txt", before);
  assert.equal(threadOf(f.home, A)?.state, "running", "the thread runs the first attempt");
}

/** The `gh` calls that open, read or merge a pull request. */
function prCalls(gh: StandIn): string[][] {
  return gh.calls().filter((args) => args[0] === "pr");
}

test(
  "with github in .loom/forge on main, the pass opens a pull request",
  withRepo(async (f) => {
    f.commitFile("main", ".loom/forge", "github\n");
    await offer(f);

    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("; "));
    assert.equal(
      kinds(result.lines)[0],
      "land",
      `the candidate is offered to the gate: ${result.lines.join(" / ")}`,
    );

    const calls = prCalls(f.gh);
    const creates = calls.filter((args) => args[1] === "create");
    assert.equal(
      calls.filter((args) => args[1] === "list").length,
      1,
      "the site is asked for the branch's open pull requests",
    );
    assert.equal(creates.length, 1, "one pull request is opened");
    assert.ok(
      creates[0]?.includes(`job/${A}-1`),
      `the pull request is the candidate's: ${creates[0]?.join(" ")}`,
    );
    assert.equal(threadOf(f.home, A)?.state, "candidate", "a pending answer moves no thread");

    // The pending candidate is offered on every pass until the site answers,
    // and each pass runs the merge step that `main` named: the pull request is
    // read and armed again, and no second one is opened.
    const again = await f.run();
    assert.equal(again.code, 0, again.errs.join("; "));
    assert.equal(kinds(again.lines)[0], "land", "the pending candidate is offered again");
    assert.equal(prCalls(f.gh).filter((args) => args[1] === "create").length, 1, "one pull request");
    assert.ok(
      prCalls(f.gh).filter((args) => args[1] === "view").length >= 1,
      "the site is asked for the pull request's verdict again",
    );
  }),
);

test(
  "with no .loom/forge, the pass lands with the local step and never calls gh",
  withRepo(async (f) => {
    await offer(f);

    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("; "));
    assert.deepEqual(kinds(result.lines), ["land"]);
    assert.equal(threadOf(f.home, A)?.state, "landed", "the local step landed the candidate");
    assert.equal(f.gh.calls().length, 0, "the local step never runs gh");
    // The landed thread's worktree goes in a pass of its own.
    const cleaned = await f.run();
    assert.equal(cleaned.code, 0, cleaned.errs.join("; "));
    assert.deepEqual(kinds(cleaned.lines), ["remove-worktree"]);
    assert.equal(f.gh.calls().length, 0, "the local step never runs gh");
  }),
);

test(
  "with local in .loom/forge, the pass lands as it does with no file",
  withRepo(async (f) => {
    f.commitFile("main", ".loom/forge", "local\n");
    await offer(f);

    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("; "));
    assert.deepEqual(kinds(result.lines), ["land"]);
    assert.equal(threadOf(f.home, A)?.state, "landed", "the local step landed the candidate");
    assert.equal(f.gh.calls().length, 0, "the local step never runs gh");

    // The record is the local lander's: one land, landed, on the main it was
    // offered on.
    const lands = LandDb.open(join(f.home, DEFAULT_LAND_DB));
    try {
      const records = lands.records();
      assert.equal(records.length, 1);
      assert.equal(records[0]?.outcome, "landed");
    } finally {
      lands.close();
    }
  }),
);

test(
  "with an unknown word in .loom/forge, the pass stops with exit 2 and applies nothing",
  withRepo(async (f) => {
    f.commitFile("main", ".loom/forge", "gitlab\n");
    // The thread is a candidate with nothing else to do: its only attempt ran,
    // and this case would otherwise see the next attempt queued instead of the
    // candidate the gate would be offered. The word stops the pass either way,
    // because the forge is built before the first action is applied.
    openThread(f);
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      assert.equal(threads.start("app", A, NOW, `${A}-1`).ok, true);
      const head = f.main();
      assert.equal(
        threads.succeed("app", A, NOW, { branch: `job/${A}-1`, head }).ok,
        true,
        "the thread holds the candidate the gate would be offered",
      );
    } finally {
      threads.close();
    }
    const before = f.remoteMain();

    const result = await f.run();
    assert.equal(result.code, 2, "a word that is neither choice stops the pass");
    assert.equal(result.lines.length, 0, "no action is printed");
    const said = result.errs.join("\n");
    assert.match(said, /gitlab/, "the line names the word the file holds");
    assert.match(said, /local/, "the line names a word it accepts");
    assert.match(said, /github/, "the line names the other word it accepts");

    assert.equal(threadOf(f.home, A)?.state, "candidate", "the thread did not move");
    assert.equal(f.remoteMain(), before, "main did not move");
    assert.equal(f.gh.calls().length, 0, "neither merge step ran");
  }),
);

test(
  "a job branch that names github cannot change the choice main made",
  withRepo(async (f) => {
    f.commitFile("main", ".loom/forge", "local\n");
    // The candidate adds `.loom/forge` holding `github` to its own branch, in
    // the commit the run records, so the branch that is offered names a merge
    // step of its own.
    await offer(f, () => {
      const worktree = join(f.worktrees, `${A}-1`);
      mkdirSync(join(worktree, ".loom"), { recursive: true });
      writeFileSync(join(worktree, ".loom", "forge"), "github\n");
      git(worktree, ["add", ".loom/forge"]);
      git(worktree, ["commit", "--quiet", "-m", "chore: the branch's own choice"]);
    });

    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("; "));
    assert.deepEqual(kinds(result.lines), ["land"]);
    assert.equal(f.gh.calls().length, 0, "the choice is main's, not the branch's");

    // The branch's diff touches `.loom/`, which the gate refuses: the local
    // step ran, and it refused the candidate rather than land it.
    const thread = threadOf(f.home, A);
    assert.equal(thread?.state, "ready", "a refusal the candidate can settle is another attempt");
    assert.equal(thread?.reason, "policy");
    const lands = LandDb.open(join(f.home, DEFAULT_LAND_DB));
    try {
      const records = lands.records();
      assert.equal(records.length, 1);
      assert.equal(records[0]?.outcome, "rejected", "the local step is the one that answered");
      assert.equal(records[0]?.reason, "policy");
    } finally {
      lands.close();
    }
  }),
);
