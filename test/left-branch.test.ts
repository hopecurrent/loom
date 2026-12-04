// SPDX-License-Identifier: LicenseRef-Proprietary
// A run finds the worker's commit on whatever branch holds it (0084).
//
// On 4 Dec the worker for 0053 made a branch of its own and committed there;
// its checks were green and the run failed, because loom looked only at
// `job/0053` and found the base. Two cases, one per bullet of the brief:
//
//  - an agent that makes a branch and commits on it: the run succeeds, the job's
//    branch holds that commit, and the log says which branch the worker made;
//  - an agent that checks out an unrelated commit: the run fails, and the reason
//    names both the commit and the base.
//
// The agent here is a script. Nothing waits on a sleep.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareWorktree, runJob } from "../src/runner.ts";
import type { Job } from "../src/core/index.ts";
import type { Lease } from "../src/core/index.ts";

const MODEL = "deepseek/deepseek-v4.1-flash-1017";

const BASE_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};
for (const name of [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "AGENT_CMD",
  "LOOM_MODEL",
  "LOOM_MODELS_ALLOWED",
  "LOOM_DAY_CAP_USD",
  "LOOM_RUN_CAP_USD",
  "LOOM_THINKING",
  "LOOM_AGENT_DIR",
  "LOOM_OWNER_AUTH",
  "LOOM_HOME",
  "LOOM_PROJECT",
  "LOOM_GIT_IDENTITY",
  "LOOM_RUN_TIMEOUT_MS",
  "AGENT_TIMEOUT_MS",
]) {
  delete BASE_ENV[name];
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", env: BASE_ENV }).trim();
}

function commitFile(cwd: string, name: string, text: string, message: string): string {
  writeFileSync(join(cwd, name), text);
  git(cwd, ["add", name]);
  git(cwd, ["commit", "-q", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

/** A repository on `main` with one commit. */
function makeRepo(dir: string): string {
  const repo = join(dir, "target");
  const made = join(dir, "made");
  mkdirSync(made, { recursive: true });
  git(made, ["init", "-q", "-b", "main"]);
  commitFile(made, "base.txt", "base\n", "base");
  git(made, ["init", "-q", "--bare", repo]);
  git(made, ["remote", "add", "origin", repo]);
  git(made, ["push", "-q", "origin", "main"]);
  return repo;
}

/** An agent that makes a branch of its own and commits there. */
function writeLeftBranchAgent(dir: string, text: string): string {
  const path = join(dir, "left-branch.sh");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      "git checkout -q -b worker/own",
      `printf '%s\\n' ${JSON.stringify(text)} > made.txt`,
      "git add made.txt",
      "git -c user.name=a -c user.email=a@example.com commit -q -m work",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/**
 * An agent that checks out a commit that is not a descendant of the base: a
 * root of its own, with no history in common.
 */
function writeUnrelatedAgent(dir: string): string {
  const path = join(dir, "unrelated.sh");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      "tree=$(git write-tree)",
      `elsewhere=$(git commit-tree "$tree" -m unrelated)`,
      'git checkout -q --detach "$elsewhere"',
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

interface Ran {
  outcome: "succeeded" | "failed";
  error: string | null;
  candidate: { branch: string; head: string } | null;
  log: string;
  worktree: string;
  branch: string;
}

async function run(dir: string, agent: string, id: string): Promise<Ran> {
  const repo = makeRepo(dir);
  const worktreesDir = join(dir, "worktrees");
  const job: Job = {
    id,
    source: "test",
    repo,
    base: "main",
    task: "plan/issues/0001-the-task.md",
    agent: "fake",
    createdAt: 1,
    inputCommit: null,
    model: null,
  } as Job;
  const lease: Lease = { jobId: id, worker: "w1", fence: 1, until: 1_000_000 } as Lease;
  const env: NodeJS.ProcessEnv = {
    ...BASE_ENV,
    AGENT_CMD: agent,
    LOOM_MODEL: MODEL,
    LOOM_MODELS_ALLOWED: MODEL,
    LOOM_ALLOW_UNPRICED: "1",
  };
  const result = await runJob(job, lease, {
    cwd: dir,
    env,
    repoPath: repo,
    worktreesDir,
    ttlMs: 0,
    timeoutMs: 60_000,
    capMicroUsd: 0,
    now: () => 1_000,
  });
  const worktree = join(worktreesDir, id);
  return {
    outcome: result.outcome,
    error: result.error,
    candidate: result.candidate,
    log: readFileSync(result.logPath, "utf8"),
    worktree,
    branch: result.branch,
  };
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-left-branch-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a run whose worker made its own branch moves the job's branch to that commit", async () => {
  await withTemp(async (dir) => {
    const ran = await run(dir, writeLeftBranchAgent(dir, "made"), "left");

    assert.equal(ran.outcome, "succeeded", ran.error ?? "");
    assert.equal(ran.candidate?.branch, "job/left", "the candidate is the job's branch");

    // The job's branch holds the commit the worker made, not the base.
    const jobTip = git(ran.worktree, ["rev-parse", "refs/heads/job/left"]);
    const workerTip = git(ran.worktree, ["rev-parse", "HEAD"]);
    assert.equal(jobTip, workerTip, "the job's branch was moved to HEAD");
    assert.equal(
      git(ran.worktree, ["show", "job/left:made.txt"]),
      "made",
      "the commit the branch holds is the worker's",
    );
    assert.equal(ran.candidate?.head, jobTip);

    // And the log says which branch the worker made.
    assert.match(ran.log, /the worker made branch worker\/own/);
  });
});

test("a run whose worker checked out an unrelated commit fails, naming both commits", async () => {
  await withTemp(async (dir) => {
    const ran = await run(dir, writeUnrelatedAgent(dir), "stranger");

    assert.equal(ran.outcome, "failed");
    assert.equal(ran.candidate, null, "nothing is offered to the gate");

    const head = git(ran.worktree, ["rev-parse", "HEAD"]);
    const base = git(ran.worktree, ["rev-parse", "main"]);
    assert.ok(ran.error !== null, "the run carries a reason");
    assert.match(ran.error, new RegExp(head.slice(0, 7)), "the reason names the commit");
    assert.match(ran.error, new RegExp(base.slice(0, 7)), "the reason names the base");
    assert.match(ran.error, /not a descendant/);

    // The job's branch was not moved: the refusal changes nothing.
    assert.equal(
      git(ran.worktree, ["rev-parse", "refs/heads/job/stranger"]),
      base,
      "the job's branch still sits at its base",
    );
  });
});

test("prepareWorktree cuts the worktree from the job's base", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const prepared = prepareWorktree(
      { id: "prep", base: "main", repo } as Job,
      { cwd: dir, worktreesDir: join(dir, "worktrees"), repoPath: repo },
    );
    assert.equal(prepared.branch, "job/prep");
    assert.equal(
      git(prepared.path, ["rev-parse", "HEAD"]),
      git(repo, ["rev-parse", "main"]),
    );
  });
});
