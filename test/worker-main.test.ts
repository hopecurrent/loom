// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ledger } from "../src/ledger.ts";
import { Store } from "../src/store.ts";
import type { Job } from "../src/core/index.ts";

/**
 * The worker program, `bin/loom-worker`, run as a deployment runs it: the
 * script, its preflight, and the runner module behind `src/worker-main.ts`.
 *
 * The question is what a worker is handed and what it owes back. It runs the
 * job it claimed, in that job's repository, from that job's base, on that job's
 * task. The agent gets a home of its own. The run leaves one ledger row, and a
 * weaver's run names its weaver. The agent's exit status decides the outcome.
 *
 * The script works in the checkout it lives in, so each test builds a checkout
 * in a temporary directory: the two scripts copied, and `src` linked. The agent
 * is a shell script that spends nothing, and the agent-dir holds a made-up key.
 */

const ROOT = join(import.meta.dirname, "..");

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
// A hook runs with git's own variables pointing at the hook's repository, and
// a desk may carry a worker's settings. Neither may reach these runs.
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
    copyFileSync(join(ROOT, "bin", name), join(checkout, "bin", name));
    chmodSync(join(checkout, "bin", name), 0o755);
  }
  symlinkSync(join(ROOT, "src"), join(checkout, "src"));
  return checkout;
}

/** A repository whose `trunk` holds a file `main` does not, and two task files. */
function makeRepo(dir: string): string {
  const repo = join(dir, "target");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, "README.md"), "the base\n");
  writeFileSync(join(repo, "TASK.md"), "do the work\n");
  writeFileSync(join(repo, "OTHER.md"), "do the other work\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  git(repo, ["checkout", "--quiet", "-b", "trunk"]);
  writeFileSync(join(repo, "only-on-trunk.txt"), "trunk\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "trunk"]);
  git(repo, ["checkout", "--quiet", "main"]);
  return repo;
}

function writeAgent(dir: string, name: string, body: readonly string[]): string {
  const path = join(dir, `${name}.sh`);
  writeFileSync(path, `#!/bin/sh\nset -eu\n${body.join("\n")}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The agent's three arguments are the worktree, the task and the log. */
const REPORTS = [
  `printf 'task=%s\\n' "$2"`,
  `printf 'home=%s\\n' "$HOME"`,
  `printf 'model=%s thinking=%s\\n' "\${LOOM_MODEL:-}" "\${LOOM_THINKING:-}"`,
  `if [ -e only-on-trunk.txt ]; then echo 'base=trunk'; else echo 'base=main'; fi`,
];
const COMMITS = [
  "printf 'made by the agent\\n' > agent.txt",
  "git add agent.txt",
  "git -c user.name=agent -c user.email=agent@example.com commit -m 'agent: work'",
];

/** What a worker's preflight reads: an agent-dir and the owner's auth, both made up. */
function workerEnv(dir: string, agent: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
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
    // The deployment states the models a worker may run; unset refuses it.
    LOOM_MODELS_ALLOWED: "deepseek/deepseek-v4.1-flash-1017,deepseek/deepseek-v4-pro",
    // A worker states the most all runs may cost in one UTC day.
    LOOM_DAY_CAP_USD: "25.00",
    // The most one run may cost, and the reason a run over it fails.
    LOOM_RUN_CAP_USD: "0.50",
    LOOM_AGENT_DIR: agentDir,
    LOOM_OWNER_AUTH: ownerAuth,
    ...extra,
  };
}

interface Enqueued {
  id: string;
  source?: string;
  repo: string;
  base?: string;
  task: string;
}

async function enqueue(checkout: string, job: Enqueued): Promise<void> {
  mkdirSync(join(checkout, "var"), { recursive: true });
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    await store.enqueue({
      id: job.id,
      source: job.source ?? "test",
      repo: job.repo,
      base: job.base ?? "main",
      task: job.task,
      agent: "fake",
      createdAt: 1_000,
    });
  } finally {
    store.close();
  }
}

async function readJob(checkout: string, id: string): Promise<Job | undefined> {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return await store.job(id);
  } finally {
    store.close();
  }
}

async function readJobs(checkout: string): Promise<Job[]> {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return await store.jobs();
  } finally {
    store.close();
  }
}

function readRuns(checkout: string): ReturnType<Ledger["runs"]> {
  const ledger = Ledger.open(join(checkout, "var/loom.db"));
  try {
    return ledger.runs();
  } finally {
    ledger.close();
  }
}

interface Ran {
  status: number | null;
  out: string;
  err: string;
}

/** Run the worker script once, from a directory that is not its checkout. */
function work(checkout: string, cwd: string, env: NodeJS.ProcessEnv, args: readonly string[] = []): Ran {
  const ran = spawnSync(join(checkout, "bin/loom-worker"), ["--worker=w1", "--timeout=10000", ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: ran.status, out: ran.stdout, err: ran.stderr };
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-worker-main-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a worker runs the job it claimed: the job's repo, base and task, a home of its own, one ledger row", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir, "works", [...REPORTS, ...COMMITS]);
    await enqueue(checkout, { id: "j1", repo, base: "trunk", task: join(repo, "OTHER.md") });

    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 0, ran.err);
    assert.match(ran.out, /^run j1 succeeded exit=0 /m);

    const log = readFileSync(join(checkout, "var/log/j1.log"), "utf8");
    assert.ok(log.includes(`task=${join(repo, "OTHER.md")}`), "the agent is handed the job's task");
    assert.match(log, /^base=trunk$/m, "the worktree is cut from the job's base");
    assert.match(log, /^home=.*\/var\/homes\/j1$/m, "the agent's home is the run's own");
    assert.match(log, /^model=deepseek\/deepseek-v4\.1-flash-1017 thinking=off$/m, "the worker names its model");
    assert.equal(
      git(repo, ["rev-parse", "job/j1~1"]),
      git(repo, ["rev-parse", "trunk"]),
      "the branch is in the job's repository, on the job's base",
    );
    assert.ok(existsSync(join(checkout, "var/homes/j1")));

    assert.equal((await readJob(checkout, "j1"))?.state, "succeeded");
    const runs = readRuns(checkout);
    assert.equal(runs.length, 1, "one row for the run");
    assert.equal(runs[0]?.runId, "j1#1");
    assert.equal(runs[0]?.sessionId, null, "a job no weaver enqueued names none");
  });
});

test("a weaver's job writes a ledger row that names its weaver, and --session still wins", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir, "works", COMMITS);
    const task = join(repo, "TASK.md");
    await enqueue(checkout, { id: "w1-a", source: "weaver:w1", repo, task });

    const first = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(first.status, 0, first.err);
    assert.deepEqual(readRuns(checkout).map((run) => [run.runId, run.sessionId]), [["w1-a#1", "w1"]]);

    await enqueue(checkout, { id: "w1-b", source: "weaver:w1", repo, task });
    const second = work(checkout, dir, workerEnv(dir, agent), ["--session=named"]);
    assert.equal(second.status, 0, second.err);
    assert.equal(
      readRuns(checkout).find((run) => run.runId === "w1-b#1")?.sessionId,
      "named",
    );
  });
});

test("an agent that commits and exits 1 leaves the job failed: the script does not decide", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir, "commits-then-fails", [...COMMITS, "exit 1"]);
    await enqueue(checkout, { id: "j3", repo, task: join(repo, "TASK.md") });

    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 1, "the worker's status is the run's");
    assert.match(ran.out, /^run j3 failed exit=1 /m);
    assert.notEqual(git(repo, ["rev-parse", "job/j3"]), git(repo, ["rev-parse", "main"]), "the commit is there");
    assert.equal((await readJob(checkout, "j3"))?.state, "failed");
    assert.equal(readRuns(checkout).length, 1, "a failed run still has its row");
  });
});

test("a failed run queues no fix: the worker leaves the issue to the tick", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir, "commits-then-fails", [...COMMITS, "exit 1"]);
    // A job whose task is an issue: the old worker's own fix loop keyed its fix
    // task on this name. It must queue nothing now; `decide` starts the next
    // attempt, and the tick queues it.
    const issues = join(repo, "plan", "issues");
    mkdirSync(issues, { recursive: true });
    const issue = join(issues, "0099-a-task-that-fails.md");
    writeFileSync(issue, "# A task that fails\n\n## Definition of done\n\nit passes\n");
    await enqueue(checkout, { id: "f1", repo, task: issue });

    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 1, "the worker's status is the run's");
    assert.match(ran.out, /^run f1 failed exit=1 /m);
    assert.equal((await readJob(checkout, "f1"))?.state, "failed");

    const jobs = await readJobs(checkout);
    assert.deepEqual(
      jobs.map((job) => job.id),
      ["f1"],
      "a failed run queues no fix: the tick queues the next attempt",
    );
    assert.deepEqual(
      jobs.filter((job) => job.source.startsWith("fix:")),
      [],
      "no fix task is queued",
    );
    assert.equal(existsSync(join(checkout, "var/fix")), false, "no fix task text is written");
  });
});

test("loom has no run verb: it exits 2 as an unknown command, and the usage text does not offer it", async () => {
  await withTemp(async (dir) => {
    const ran = spawnSync("node", [join(ROOT, "src/main.ts"), "run"], { cwd: dir, env: BASE_ENV, encoding: "utf8" });
    assert.equal(ran.status, 2);
    assert.match(ran.stderr, /unknown command/);
    const help = spawnSync("node", [join(ROOT, "src/main.ts"), "help"], { cwd: dir, env: BASE_ENV, encoding: "utf8" });
    assert.equal(help.status, 0);
    assert.doesNotMatch(help.stdout, /^\s*run\b/m);
  });
});

test("a worker with nothing queued exits 0 and claims nothing", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const agent = writeAgent(dir, "never-called", ["exit 9"]);

    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 0, ran.err);
    assert.match(ran.out, /^nothing to claim$/m);
    assert.equal(existsSync(join(checkout, "var/worktrees")), false, "no worktree was made");
    assert.equal(existsSync(join(checkout, "var/log")), false, "no run was logged");
    assert.deepEqual(readRuns(checkout), []);
  });
});

test("a worker whose preflight refuses starts no run", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir, "works", COMMITS);
    await enqueue(checkout, { id: "j5", repo, task: join(repo, "TASK.md") });

    // No auth.json in the agent-dir: the worker cannot prove whose key it holds.
    const env = workerEnv(dir, agent, { LOOM_AGENT_DIR: join(dir, "no-agent-dir") });
    const ran = work(checkout, dir, env);
    assert.equal(ran.status, 2);
    assert.match(ran.err, /preflight refused/);
    assert.equal((await readJob(checkout, "j5"))?.state, "queued", "the job was not claimed");
  });
});

test("--loop claims again after a run, and waits when nothing is queued", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir, "works", COMMITS);
    const task = join(repo, "TASK.md");
    await enqueue(checkout, { id: "l1", repo, task });
    await enqueue(checkout, { id: "l2", repo, task });

    const child = spawn(join(checkout, "bin/loom-worker"), ["--loop", "--worker=w1", "--timeout=10000"], {
      cwd: dir,
      env: workerEnv(dir, agent, { LOOM_IDLE_MS: "20" }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    // Two runs, then two idle turns: the second proves the wait ended in a claim.
    const idleTwice = /run l1 [\s\S]*run l2 [\s\S]*nothing to claim\n[\s\S]*nothing to claim\n/;
    try {
      await new Promise<void>((resolvePromise, reject) => {
        const guard = setTimeout(() => {
          reject(new Error(`the loop did not go idle twice in 30s:\n${out}`));
        }, 30_000);
        child.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString("utf8");
          if (idleTwice.test(out)) {
            clearTimeout(guard);
            resolvePromise();
          }
        });
        child.on("exit", (code) => {
          clearTimeout(guard);
          reject(new Error(`the loop ended by itself with ${code}:\n${out}`));
        });
      });
    } finally {
      child.removeAllListeners("exit");
      const gone = new Promise<void>((resolvePromise) => {
        child.once("exit", () => {
          resolvePromise();
        });
      });
      if (child.pid !== undefined && child.exitCode === null) process.kill(child.pid, "SIGTERM");
      await gone;
    }
    assert.match(out, /^run l1 succeeded /m);
    assert.match(out, /^run l2 succeeded /m);
    assert.equal(readRuns(checkout).length, 2);
  });
});
