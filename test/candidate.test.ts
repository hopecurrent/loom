// SPDX-License-Identifier: LicenseRef-Proprietary
// A green result names its branch and head (`JOB-candidate`, 0064). A green
// result used to record an outcome only, and the lander then tested whatever
// the branch tip held when it got there. One case per bullet of the brief:
//
//  - `finish` takes the candidate, which names the branch and its head commit,
//    and the runner passes both.
//  - the store refuses a `succeeded` result with no candidate, inside its
//    transaction.
//
// The agent here is a script: it commits, so the run leaves a branch whose head
// the runner can read. Nothing waits on a sleep.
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
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Store } from "../src/store.ts";
import type { JobInput } from "../src/store.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const TASK = "plan/issues/0001-the-task.md";
const TTL = 60_000;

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

const HEAD = "a".repeat(40);
const CANDIDATE = { branch: "job/j10", head: HEAD };

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", env: BASE_ENV }).trim();
}

function job(id: string, createdAt: number, extra: Partial<JobInput> = {}): JobInput {
  return {
    id,
    source: "test",
    repo: "app",
    base: "main",
    task: "task.md",
    agent: "worker",
    createdAt,
    ...extra,
  };
}

async function withStore(fn: (store: Store, path: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-candidate-"));
  const path = join(dir, "loom.db");
  const store = Store.open(path);
  try {
    await fn(store, path);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ *
 * The store: `finish` takes the candidate, and refuses a green result
 * that names none, inside its transaction.
 * ------------------------------------------------------------------ */

test("finish records the branch and head a green result names", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const lease = await store.claim("w1", TTL, 100);
    assert.ok(lease);
    assert.equal((await store.job("j10"))?.candidate, null, "a queued job names none");

    assert.equal(await store.finish("j10", lease.fence, "succeeded", 150, CANDIDATE), true);
    const stored = await store.job("j10");
    assert.equal(stored?.state, "succeeded");
    assert.deepEqual(stored?.candidate, CANDIDATE, "the record names what the run left");
  });
});

test("the store refuses a green result that names no candidate, and changes no row", async () => {
  await withStore(async (store, path) => {
    await store.enqueue(job("j10", 10));
    const lease = await store.claim("w1", TTL, 100);
    assert.ok(lease);
    const events = (await store.events(0)).length;
    const before = rowBytes(path, "j10");

    // Nothing at all, and each half on its own: the gate needs both.
    for (const none of [undefined, null, { branch: "", head: "" }, { branch: "job/j10" }, { head: HEAD }]) {
      await assert.rejects(
        store.finish("j10", lease.fence, "succeeded", 150, none as never),
        /names its candidate/,
        `a succeeded result with ${JSON.stringify(none)} is refused`,
      );
    }

    const stored = await store.job("j10");
    assert.equal(stored?.state, "leased", "the refusal is inside the transaction");
    assert.equal(stored?.candidate, null);
    assert.equal(stored?.fence, lease.fence, "the fence did not move");
    assert.ok(await store.lease("j10"), "the lease is still held");
    assert.equal((await store.events(0)).length, events, "a refusal appends no event");
    assert.equal(rowBytes(path, "j10"), before, "no column changed");
  });
});

test("a red result names no candidate, and one it carries is not recorded", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const lease = await store.claim("w1", TTL, 100);
    assert.ok(lease);

    assert.equal(await store.finish("j10", lease.fence, "failed", 150, CANDIDATE), true);
    const stored = await store.job("j10");
    assert.equal(stored?.state, "failed");
    assert.equal(stored?.candidate, null, "nothing red is offered to the gate");
  });
});

test("loom done names the candidate on the command line, and refuses without one", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const store = Store.open(join(checkout, "var/loom.db"));
    let fence: number;
    try {
      await store.enqueue(job("j10", 10, { repo }));
      const lease = await store.claim("w1", TTL, 100);
      assert.ok(lease);
      fence = lease.fence;
    } finally {
      store.close();
    }

    const done = (extra: readonly string[]) =>
      spawnSync("node", [join(checkout, "src/main.ts"), "done", "j10", `--fence=${fence}`, ...extra], {
        cwd: checkout,
        env: BASE_ENV,
        encoding: "utf8",
      });

    const bare = done([]);
    assert.equal(bare.status, 2, "a green result with no candidate is refused");
    assert.match(bare.stderr, /names its candidate/);
    assert.equal((await stored(checkout, "j10"))?.state, "leased", "and the job did not move");

    const named = done([`--branch=${CANDIDATE.branch}`, `--head=${CANDIDATE.head}`]);
    assert.equal(named.status, 0, named.stderr);
    const storedJob = await stored(checkout, "j10");
    assert.equal(storedJob?.state, "succeeded");
    assert.deepEqual(storedJob?.candidate, CANDIDATE);
  });
});

/* ------------------------------------------------------------------ *
 * The runner: it reads the head the run left and passes both.
 * ------------------------------------------------------------------ */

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

/** A repository with one task file on `main`. */
function makeRepo(dir: string): string {
  const repo = join(dir, "target");
  mkdirSync(join(repo, "plan/issues"), { recursive: true });
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, TASK), "# The task\n\n## Definition of done\n\nIt works.\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  return repo;
}

/** An agent that commits one file, so the run leaves a branch with a head. */
function writeAgent(dir: string): string {
  const path = join(dir, "agent.sh");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      "printf 'made\\n' > made.txt",
      "git add made.txt",
      "git -c user.name=a -c user.email=a@example.com commit -q -m work",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** An agent that exits zero having committed nothing: a green run with no work. */
function writeIdleAgent(dir: string): string {
  const path = join(dir, "idle.sh");
  writeFileSync(path, ["#!/bin/sh", "set -eu", "exit 0", ""].join("\n"));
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
    LOOM_MODEL: "deepseek/deepseek-v4.1-flash-1017",
    LOOM_MODELS_ALLOWED: "deepseek/deepseek-v4.1-flash-1017",
    LOOM_DAY_CAP_USD: "25.00",
    LOOM_RUN_CAP_USD: "0.50",
    LOOM_AGENT_DIR: agentDir,
    LOOM_OWNER_AUTH: ownerAuth,
  };
}

function enqueue(checkout: string, repo: string, id: string): { status: number | null; err: string } {
  const ran = spawnSync(
    "node",
    [join(checkout, "src/main.ts"), "enqueue", `--id=${id}`, `--repo=${repo}`, `--task=${TASK}`, "--agent=fake"],
    { cwd: checkout, env: BASE_ENV, encoding: "utf8" },
  );
  return { status: ran.status, err: ran.stderr };
}

function work(checkout: string, cwd: string, env: NodeJS.ProcessEnv) {
  return spawnSync(join(checkout, "bin", "loom-worker"), ["--worker=w1", "--timeout=20000"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
}

async function stored(checkout: string, id: string) {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return await store.job(id);
  } finally {
    store.close();
  }
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-candidate-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a green run records the branch it committed on and the head it left", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const env = workerEnv(dir, writeAgent(dir));

    assert.equal(enqueue(checkout, repo, "green").status, 0);
    const ran = work(checkout, dir, env);
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);

    const job = await stored(checkout, "green");
    assert.equal(job?.state, "succeeded");
    assert.equal(job?.candidate?.branch, "job/green", "the runner passes the branch");

    // The head is the commit the run left, and git agrees it is the tip.
    const worktree = join(checkout, "var/worktrees/green");
    assert.equal(job?.candidate?.head, git(worktree, ["rev-parse", "HEAD"]));
    assert.equal(
      readFileSync(join(worktree, "made.txt"), "utf8"),
      "made\n",
      "the head names the commit the work is in",
    );
  });
});

test("a green run that left no commit records no candidate", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const env = workerEnv(dir, writeIdleAgent(dir));

    assert.equal(enqueue(checkout, repo, "idle").status, 0);
    const ran = work(checkout, dir, env);
    assert.equal(ran.status, 1, `${ran.stdout}\n${ran.stderr}`);
    assert.match(ran.stdout, /^run idle failed /m);

    const job = await stored(checkout, "idle");
    assert.equal(job?.state, "failed", "a branch still at its base is not work");
    assert.equal(job?.candidate, null, "and it names nothing for the gate");
  });
});

/* ------------------------------------------------------------------ *
 * The record, read straight from the store.
 * ------------------------------------------------------------------ */

/** The whole job row as the database holds it, for a byte-for-byte comparison. */
function rowBytes(path: string, id: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return JSON.stringify(db.prepare("SELECT * FROM jobs WHERE id = ?").get(id));
  } finally {
    db.close();
  }
}
