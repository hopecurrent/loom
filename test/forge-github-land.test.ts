// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * GATE-github-verdict: the GitHub forge takes a pull request to a verdict, or
 * answers that it has none yet.
 *
 * The adapter runs `gh` and `git` by name, so the test puts a stand-in `gh`
 * first on `PATH`. It records every call and answers `pr view` from a file the
 * test writes, which is what the site would say about the pull request. A real
 * temporary repository with a bare remote holds the branch, so the policy diff
 * is real git.
 *
 * Three states: merged is a landing, a failed check is a refusal with the URL,
 * and a check still running is pending — which writes no land record and uses
 * no attempt, so the next tick offers the same candidate again. A candidate
 * that changes a policy path or an `approved:` line is refused before the site
 * is asked to merge, so the stand-in `gh` records no `merge` call.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_LAND_DB, LandDb } from "../src/land.ts";
import { Store } from "../src/store.ts";
import { GitHubForge } from "../src/forge-github.ts";
import { applyAction, DEFAULT_THREADS_DB, openApprovedThread, tick } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Action } from "../src/core/index.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const ISSUE = "0100-a-brief";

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
// A test's git must answer about the repository it is told to work in, never
// about whatever repository the test runner itself was started from.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete ENV[name];

function git(cwd: string, ...args: string[]): string {
  const ran = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env: ENV },
  );
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

interface StandIn {
  bin: string;
  /** Every `gh` call, one argument list per line, in order. */
  calls: () => string[][];
  /** The answer `gh pr view` gives, as the JSON the site would print. */
  view: (body: unknown) => void;
}

/** A stand-in `gh`: it logs every call and answers `pr view` from a file. */
function standInGh(dir: string): StandIn {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "gh.log");
  const view = join(dir, "gh-view.json");
  writeFileSync(log, "");
  writeFileSync(view, JSON.stringify({ state: "OPEN", mergedAt: null, url: "https://example.invalid/pull/7" }));
  const script = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "view") {
  process.stdout.write(readFileSync(${JSON.stringify(view)}, "utf8"));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "merge") {
  process.stderr.write("auto-merge enabled\\n");
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write("[]");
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
    view: (body: unknown) => writeFileSync(view, JSON.stringify(body)),
  };
}

function brief(id: string): string {
  return ["---", `id: ${id}`, "blocked-by: []", "approved: 2026-12-04", "---", `# ${id}`, "", "## Definition of done", "", "it works", ""].join("\n");
}

interface Fixture {
  dir: string;
  /** The bare remote behind the clone. */
  origin: string;
  /** The clone the adapter and the tick read. */
  repo: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  gh: StandIn;
  env: NodeJS.ProcessEnv;
}

/** Where a pass reads the target's clone from: `--repo=app` resolves to it. */
const clonePath = (home: string): string => join(home, "var", "repos", "app");

/**
 * A temporary repository with a remote: `main` with one approved issue and its
 * check file, and a `job/a` branch that adds one file. `change` names a file
 * the candidate changes instead of `a.txt`.
 */
function withRepo(fn: (f: Fixture) => Promise<void>, change = "a.txt"): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-forge-github-land-"));
    try {
      const origin = join(dir, "origin.git");
      const seed = join(dir, "seed");
      const home = join(dir, "home");
      mkdirSync(join(home, "var", "repos"), { recursive: true });
      const repo = clonePath(home);
      git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
      git(dir, "clone", "--quiet", origin, seed);
      git(seed, "checkout", "--quiet", "-b", "main");
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", `${ISSUE}.md`), brief(ISSUE));
      mkdirSync(join(seed, ".loom"), { recursive: true });
      writeFileSync(join(seed, ".loom", "checks"), "true\n");
      writeFileSync(join(seed, "README.md"), "base\n");
      git(seed, "add", "-A");
      git(seed, "commit", "--quiet", "-m", "chore: seed");
      git(seed, "push", "--quiet", "origin", "main");

      git(dir, "clone", "--quiet", origin, repo);
      git(repo, "checkout", "--quiet", "-b", "job/a");
      const path = join(repo, change);
      mkdirSync(join(path, ".."), { recursive: true });
      const policy = change.startsWith("plan/issues/") && change.endsWith(".md");
      writeFileSync(
        path,
        policy ? brief(ISSUE).replace("approved: 2026-12-04", "approved: 2027-01-01") : "a\n",
      );
      git(repo, "add", "-A");
      git(repo, "commit", "--quiet", "-m", "feat: a");
      git(repo, "push", "--quiet", "origin", "job/a");

      const gh = standInGh(dir);
      const env: NodeJS.ProcessEnv = { ...ENV, PATH: `${gh.bin}:${ENV.PATH ?? ""}` };
      await fn({ dir, origin, repo, home, gh, env });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Every `gh` call that was a `pr merge`. */
function merges(gh: StandIn): string[][] {
  return gh.calls().filter((args) => args[0] === "pr" && args[1] === "merge");
}

/** The land records the lander's database holds. */
function landRecords(home: string): number {
  const lands = LandDb.open(join(home, DEFAULT_LAND_DB));
  try {
    return lands.records().length;
  } finally {
    lands.close();
  }
}

test(
  "a merged pull request is a landing",
  withRepo(async ({ repo, gh, env }) => {
    gh.view({ state: "MERGED", mergedAt: "2026-12-04T12:05:00Z", url: "https://example.invalid/pull/7" });
    const outcome = await new GitHubForge({ env }).land({ repo, branch: "job/a" });
    assert.equal(outcome.landed, true, JSON.stringify(outcome));
    assert.equal(outcome.pending ?? false, false);
    assert.equal(merges(gh).length, 1, "auto-merge was armed");
    const armed = merges(gh)[0] ?? [];
    assert.equal(armed[2], "job/a");
    assert.deepEqual(armed.slice(3), ["--auto", "--rebase"]);
  }),
);

test(
  "a failed check is a refusal with the pull request's URL",
  withRepo(async ({ repo, gh, env }) => {
    gh.view({
      state: "OPEN",
      mergedAt: null,
      url: "https://example.invalid/pull/7",
      statusCheckRollup: [{ name: "checks", conclusion: "FAILURE" }],
    });
    const outcome = await new GitHubForge({ env }).land({ repo, branch: "job/a" });
    assert.equal(outcome.landed, false);
    assert.equal(outcome.reason, "checks-failed");
    assert.equal(outcome.pending ?? false, false);
    assert.match(outcome.detail ?? "", /https:\/\/example\.invalid\/pull\/7/);
  }),
);

test(
  "a closed pull request without a merge is a refusal",
  withRepo(async ({ repo, gh, env }) => {
    gh.view({ state: "CLOSED", mergedAt: null, url: "https://example.invalid/pull/7" });
    const outcome = await new GitHubForge({ env }).land({ repo, branch: "job/a" });
    assert.equal(outcome.landed, false);
    assert.equal(outcome.reason, "checks-failed");
    assert.match(outcome.detail ?? "", /https:\/\/example\.invalid\/pull\/7/);
  }),
);

test(
  "a check still running is pending, and arms auto-merge",
  withRepo(async ({ repo, gh, env }) => {
    gh.view({
      state: "OPEN",
      mergedAt: null,
      url: "https://example.invalid/pull/7",
      statusCheckRollup: [{ name: "checks", conclusion: null, status: "IN_PROGRESS" }],
    });
    const outcome = await new GitHubForge({ env }).land({ repo, branch: "job/a" });
    assert.equal(outcome.landed, false);
    assert.equal(outcome.pending, true, JSON.stringify(outcome));
    assert.equal(merges(gh).length, 1, "auto-merge was armed before the answer");
  }),
);

test(
  "a candidate that changes a policy path never has auto-merge armed",
  withRepo(
    async ({ repo, gh, env }) => {
      const outcome = await new GitHubForge({ env }).land({ repo, branch: "job/a" });
      assert.equal(outcome.landed, false);
      assert.equal(outcome.reason, "policy");
      assert.equal(outcome.pending ?? false, false);
      assert.deepEqual(merges(gh), [], "no merge was asked for");
      assert.deepEqual(
        gh.calls().filter((args) => args[0] === "pr" && args[1] === "view"),
        [],
        "the site was not asked about the pull request at all",
      );
    },
    ".loom/checks",
  ),
);

test(
  "a candidate that changes an approved: line never has auto-merge armed",
  withRepo(
    async ({ repo, gh, env }) => {
      const outcome = await new GitHubForge({ env }).land({ repo, branch: "job/a" });
      assert.equal(outcome.landed, false);
      assert.equal(outcome.reason, "policy");
      assert.deepEqual(merges(gh), [], "no merge was asked for");
    },
    `plan/issues/${ISSUE}.md`,
  ),
);

/**
 * The tick's side: one pass over a thread whose candidate is at the gate. The
 * forge is a stub answering `pending`, because what is read here is what the
 * tick does with that answer — no land record, no move, and a line.
 */
test(
  "a pending answer writes no land record and moves no thread",
  withRepo(async ({ repo, home, env }) => {
    const head = git(repo, "rev-parse", "job/a");
    const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
    const jobs = Store.open(join(home, "var", "loom.db"));
    try {
      openApprovedThread(threads, {
        target: "app",
        issue: ISSUE,
        inputCommit: git(repo, "rev-parse", "main"),
        model: ALLOWED,
        createdAt: NOW,
      });
      const ready = threads.makeReady("app", ISSUE, NOW);
      assert.equal(ready.ok, true, ready.ok ? "" : ready.message);
      const started = threads.start("app", ISSUE, NOW, "job-1");
      assert.equal(started.ok, true, started.ok ? "" : started.message);
      const succeeded = threads.succeed("app", ISSUE, NOW, { branch: "job/a", head });
      assert.equal(succeeded.ok, true, succeeded.ok ? "" : succeeded.message);
      const before = threads.get("app", ISSUE);
      assert.equal(before?.state, "candidate");

      const lines: string[] = [];
      const view = {
        pending: true,
        detail: "the pull request for job/a is waiting",
      };
      const action: Action = {
        kind: "land",
        target: "app",
        issue: ISSUE,
        branch: "job/a",
        head,
        reason: "the candidate is at the gate",
      };
      await applyAction(action, {
        repo,
        base: "main",
        now: NOW + 60_000,
        env,
        cwd: home,
        threads,
        jobs,
        forge: {
          submit: async () => {},
          land: async () => ({ landed: false, ...view }),
          remove: async () => {},
        },
        out: (line) => lines.push(line),
      });

      const after = threads.get("app", ISSUE);
      assert.equal(after?.state, "candidate", "a pending answer moves no thread");
      assert.deepEqual(after?.attempts, before?.attempts, "and uses no attempt");
      assert.equal(after?.landedCommit, null);
      assert.equal(landRecords(home), 0, "no land record was written");
      assert.equal(lines.length, 1, `one line: ${JSON.stringify(lines)}`);
      assert.match(lines[0] ?? "", /waiting/);
    } finally {
      jobs.close();
      threads.close();
    }
  }),
);

test(
  "the tick offers the same candidate again while the answer is pending",
  withRepo(async ({ repo, home, env }) => {
    const head = git(repo, "rev-parse", "job/a");
    const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
    const jobs = Store.open(join(home, "var", "loom.db"));
    try {
      openApprovedThread(threads, {
        target: "app",
        issue: ISSUE,
        inputCommit: git(repo, "rev-parse", "main"),
        model: ALLOWED,
        createdAt: NOW,
      });
      assert.equal(threads.makeReady("app", ISSUE, NOW).ok, true);
      assert.equal(threads.start("app", ISSUE, NOW, "job-1").ok, true);
      assert.equal(threads.succeed("app", ISSUE, NOW, { branch: "job/a", head }).ok, true);
    } finally {
      jobs.close();
      threads.close();
    }

    const offered: string[] = [];
    const forge = {
      submit: async () => {},
      land: async (candidate: { branch: string }) => {
        offered.push(candidate.branch);
        return { landed: false, pending: true, detail: "the pull request for job/a is waiting" };
      },
      remove: async () => {},
    };
    const lines: string[] = [];
    const pass = async () =>
      tick(["--repo=app"], {
        cwd: home,
        env,
        now: () => NOW,
        out: (line) => lines.push(line),
        err: () => {},
        forge,
      });
    const first = await pass();
    const second = await pass();
    assert.deepEqual(offered, ["job/a", "job/a"], "the same candidate is offered again");
    assert.deepEqual(first.actions.map((action) => action.kind), ["land"]);
    assert.deepEqual(second.actions.map((action) => action.kind), ["land"]);

    const after = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
    try {
      assert.equal(after.get("app", ISSUE)?.state, "candidate");
      assert.deepEqual(after.events("app", ISSUE).map((event) => event.transition), [
        "open",
        "make-ready",
        "start",
        "succeed",
      ]);
    } finally {
      after.close();
    }
    assert.equal(landRecords(home), 0, "neither pass wrote a land record");
    assert.equal(lines.filter((line) => /^job\/a is waiting on/.test(line)).length, 2, JSON.stringify(lines));
  }),
);
