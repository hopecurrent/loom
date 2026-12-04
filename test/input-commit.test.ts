// SPDX-License-Identifier: LicenseRef-Proprietary
// A job that names its input commit runs the brief that commit holds, not the
// file as the caller's checkout stands when the run starts (`JOB-input-commit`,
// 0062). Two runs: one where the file moved after the enqueue, and reads the
// old text; one where the worktree's file differs from the commit, and the run
// fails for `configuration` before the agent is started.
//
// The agent here reports the first line of the task it was handed, so the log
// says which text ran. Nothing here waits on a sleep.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Store } from "../src/store.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The task path inside the repository, relative: an input commit names one. */
const TASK = "plan/issues/0001-the-task.md";
const OLD = "# The old task";
const NEW = "# The new task";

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
  "LOOM_IDLE_MS",
  "LOOM_HOME",
  "LOOM_PROJECT",
  "LOOM_GIT_IDENTITY",
  "LOOM_RUN_TIMEOUT_MS",
  "AGENT_TIMEOUT_MS",
  "WORKER_ID",
]) {
  delete BASE_ENV[name];
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", env: BASE_ENV }).trim();
}

/** A checkout the script can live in: `bin/` copied, `src` linked. */
function makeCheckout(dir: string): string {
  const checkout = join(dir, "checkout");
  mkdirSync(join(checkout, "bin"), { recursive: true });
  for (const name of ["loom", "loom-worker"]) {
    copyFileSync(join(root, "bin", name), join(checkout, "bin", name));
    chmodSync(join(checkout, "bin", name), 0o755);
  }
  symlinkSync(join(root, "src"), join(checkout, "src"));
  return checkout;
}

/** A repository whose `main` holds the old brief. */
function makeRepo(dir: string): string {
  const repo = join(dir, "target");
  mkdirSync(join(repo, "plan/issues"), { recursive: true });
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, TASK), `${OLD}\n\nDo the work.\n`);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  return repo;
}

/**
 * The agent reports the first line of the task it was handed, and commits, so
 * a run that gets that far ends green. It never decides the outcome itself.
 */
function writeAgent(dir: string): string {
  const path = join(dir, "reads.sh");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      `printf 'task=%s\\n' "$2"`,
      `head -n 1 "$2" | sed 's/^/brief=/'`,
      "printf 'read\\n' > read.txt",
      "git add read.txt",
      "git -c user.name=a -c user.email=a@example.com commit -q -m work",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** What a worker's preflight reads: an agent-dir and the owner's auth, both made up. */
function workerEnv(dir: string, agent: string): NodeJS.ProcessEnv {
  const agentDir = join(dir, "agent-dir");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "auth.json"),
    JSON.stringify({ openrouter: { type: "api_key", key: "made-up-worker-key" } }),
  );
  const ownerAuth = join(dir, "owner-auth.json");
  writeFileSync(ownerAuth, JSON.stringify({ openrouter: { type: "api_key", key: "made-up-owner-key" } }));
  return {
    ...BASE_ENV,
    AGENT_CMD: agent,
    LOOM_MODELS_ALLOWED: "deepseek/deepseek-v4.1-flash-1017",
    LOOM_DAY_CAP_USD: "25.00",
    LOOM_RUN_CAP_USD: "0.50",
    LOOM_AGENT_DIR: agentDir,
    LOOM_OWNER_AUTH: ownerAuth,
  };
}

interface Enqueued {
  id: string;
  repo: string;
  inputCommit?: string;
}

/**
 * Enqueue through the command line, so `--input-commit` is what the test
 * covers. With an input commit the task is a path inside the repository; with
 * none it is the absolute path into the checkout, as today's callers pass.
 */
function enqueue(checkout: string, job: Enqueued): { status: number | null; err: string } {
  const task = job.inputCommit === undefined ? join(job.repo, TASK) : TASK;
  const args = [
    join(checkout, "src/main.ts"),
    "enqueue",
    `--id=${job.id}`,
    `--repo=${job.repo}`,
    `--task=${task}`,
    "--agent=fake",
  ];
  if (job.inputCommit !== undefined) args.push(`--input-commit=${job.inputCommit}`);
  const ran = spawnSync("node", args, { cwd: checkout, env: BASE_ENV, encoding: "utf8" });
  return { status: ran.status, err: ran.stderr };
}

function work(checkout: string, cwd: string, env: NodeJS.ProcessEnv) {
  return spawnSync(join(checkout, "bin", "loom-worker"), ["--worker=w1", "--timeout=10000"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
}

async function jobState(checkout: string, id: string): Promise<string | undefined> {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return (await store.job(id))?.state;
  } finally {
    store.close();
  }
}

async function jobInput(checkout: string, id: string): Promise<string | null | undefined> {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return (await store.job(id))?.inputCommit;
  } finally {
    store.close();
  }
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-input-commit-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a job that names its input commit runs the brief that commit holds, after the file moved", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir);
    const commit = git(repo, ["rev-parse", "main"]);

    const queued = enqueue(checkout, { id: "old", repo, inputCommit: commit });
    assert.equal(queued.status, 0, queued.err);
    assert.equal(await jobInput(checkout, "old"), commit, "the job carries the commit it names");

    // The file moves in the owner's checkout after the enqueue, uncommitted.
    // The base is still the commit, so the worktree holds the old brief.
    writeFileSync(join(repo, TASK), `${NEW}\n\nDo something else.\n`);

    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);

    const log = readFileSync(join(checkout, "var/log/old.log"), "utf8");
    assert.match(log, new RegExp(`^brief=${OLD}$`, "m"), "the old text ran, not the new");
    assert.doesNotMatch(log, new RegExp(`^brief=${NEW}$`, "m"));
    assert.match(log, new RegExp(`^task=.*/var/worktrees/old/${TASK}$`, "m"), "read from the worktree");
    assert.equal(await jobState(checkout, "old"), "succeeded");
  });
});

test("a task that differs from the input commit fails the run for configuration, and starts no agent", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir);
    const commit = git(repo, ["rev-parse", "main"]);

    // The brief is committed under another name, and the job names the old
    // commit: the worktree holds the old text and the commit names the same
    // file's new text. A job whose base has moved past its input commit is
    // exactly the case the check is for.
    mkdirSync(join(checkout, "var"), { recursive: true });
    const store = Store.open(join(checkout, "var/loom.db"));
    try {
      await store.enqueue({
        id: "moved",
        source: "test",
        repo,
        base: "main",
        task: TASK,
        inputCommit: commit,
        agent: "fake",
        createdAt: 1_000,
      });
    } finally {
      store.close();
    }
    // The base is "main", which now holds the new text; the job's input commit
    // is the old one there. The runner must read the file and refuse.
    writeFileSync(join(repo, TASK), `${NEW}\n\nDon't forget to check.\n`);
    git(repo, ["commit", "-q", "-am", "the brief moved"]);

    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 1, `${ran.stdout}\n${ran.stderr}`);
    assert.match(ran.stdout, /^run moved failed /m);
    assert.match(ran.stdout, /configuration/);

    const log = readFileSync(join(checkout, "var/log/moved.log"), "utf8");
    assert.match(
      log,
      new RegExp(`^loom: configuration: task ${TASK} does not match input commit ${commit}`, "m"),
    );
    assert.doesNotMatch(log, /^brief=/m, "the agent never read the task");
    assert.equal(await jobState(checkout, "moved"), "failed");
  });
});

test("a job with no input commit reads its task where it stands, as it always did", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir);
    const task = join(repo, TASK);

    const queued = enqueue(checkout, { id: "plain", repo });
    assert.equal(queued.status, 0, queued.err);
    assert.equal(await jobInput(checkout, "plain"), null, "an optional flag leaves the field empty");

    // With no input commit the job names an absolute path and no check
    // applies, so the run reads that file where it stands.
    writeFileSync(task, `${NEW}\n\nDo something else.\n`);
    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    const log = readFileSync(join(checkout, "var/log/plain.log"), "utf8");
    // The job's task is the absolute path, not a path inside a worktree.
    assert.ok(log.includes(`\ntask=${task}\n`), `read where it stands:\n${log}`);
    assert.match(log, new RegExp(`^brief=${NEW}$`, "m"), "the file as it stands, not the commit");
  });
});

test("the store keeps an input commit, and a job that names none reads as null", async () => {
  await withTemp(async (dir) => {
    const path = join(dir, "loom.db");
    const store = Store.open(path);
    try {
      const named = await store.enqueue({
        id: "named",
        source: "test",
        repo: "app",
        base: "main",
        task: TASK,
        inputCommit: "a".repeat(40),
        agent: "fake",
        createdAt: 1_000,
      });
      const plain = await store.enqueue({
        id: "plain",
        source: "test",
        repo: "app",
        base: "main",
        task: "/tmp/TASK.md",
        agent: "fake",
        createdAt: 1_000,
      });
      assert.equal(named.inputCommit, "a".repeat(40));
      assert.equal(plain.inputCommit, null);
      assert.equal((await store.job("named"))?.inputCommit, "a".repeat(40), "and it reads back");
    } finally {
      store.close();
    }
  });
});
