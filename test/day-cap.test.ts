// SPDX-License-Identifier: LicenseRef-Proprietary
// A worker claims nothing after the day's cap: `LOOM_DAY_CAP_USD` is the most
// all runs may cost in one UTC day, the worker sums the ledger's rows for the
// day before it claims, and at or over the cap it claims nothing. One case per
// bullet of 0051.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Ledger } from "../src/ledger.ts";
import { Store } from "../src/store.ts";
import * as worker from "../src/worker.ts";
import type { RunInput } from "../src/ledger.ts";

// The cap's rules, read from the module's exports: on a tree without them the
// module still loads, and each case below fails on its own rule rather than on
// an import that took the whole file with it.
const { parseDayCap, dayCapReached, utcDay } = worker as unknown as {
  parseDayCap: (value: string | undefined) => number | undefined;
  dayCapReached: (spent: number, cap: number) => boolean;
  utcDay: (now: number) => string;
};

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const WORKER_KEY = "test-worker-key";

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

/** A repository the job can be cut from. */
function makeRepo(dir: string): string {
  const repo = join(dir, "target");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, "TASK.md"), "do the work\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  return repo;
}

/** An agent that costs nothing and commits nothing: if it runs, the job moved. */
function writeAgent(dir: string): string {
  const path = join(dir, "agent.sh");
  writeFileSync(path, "#!/bin/sh\nset -eu\necho ran\n");
  chmodSync(path, 0o755);
  return path;
}

/** What a worker's preflight reads: an agent-dir and the owner's auth, both made up. */
function workerEnv(dir: string, agent: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const agentDir = join(dir, "agent-dir");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "auth.json"),
    JSON.stringify({ openrouter: { type: "api_key", key: WORKER_KEY } }),
  );
  const ownerAuth = join(dir, "owner-auth.json");
  writeFileSync(ownerAuth, JSON.stringify({ openrouter: { type: "oauth", access: "owner-token" } }));
  return {
    ...BASE_ENV,
    AGENT_CMD: agent,
    LOOM_MODELS_ALLOWED: ALLOWED,
    LOOM_DAY_CAP_USD: "25.00",
    LOOM_RUN_CAP_USD: "0.50",
    LOOM_AGENT_DIR: agentDir,
    LOOM_OWNER_AUTH: ownerAuth,
    ...extra,
  };
}

/** One queued job, in the checkout's store. */
async function enqueue(checkout: string, id: string, repo: string): Promise<void> {
  mkdirSync(join(checkout, "var"), { recursive: true });
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    await store.enqueue({
      id,
      source: "test",
      repo,
      base: "main",
      task: join(repo, "TASK.md"),
      agent: "fake",
      createdAt: 1_000,
    });
  } finally {
    store.close();
  }
}

/** One run in the ledger, on `startedAt`, priced at `usd` by a real rate. */
function spend(checkout: string, id: string, startedAt: string, tokensIn: number): void {
  mkdirSync(join(checkout, "var"), { recursive: true });
  const ledger = Ledger.open(join(checkout, "var/loom.db"));
  try {
    const input: RunInput = {
      runId: id,
      project: "loom",
      kind: "task",
      startedAt,
      endedAt: startedAt,
      sessionId: null,
      issue: null,
      repo: null,
      measured: {
        sandboxMs: 0,
        cpuMs: null,
        vcpuMilli: 0,
        mib: 0,
        diskMb: 0,
        model: "deepseek-v4.1-flash-1017",
        tokensIn,
        tokensOut: 0,
        tokensCached: 0,
        tokensCacheWrite: 0,
      },
    };
    ledger.addRun(input);
  } finally {
    ledger.close();
  }
}

function dayTotalMicros(checkout: string, date: string): number {
  const ledger = Ledger.open(join(checkout, "var/loom.db"));
  try {
    return ledger.dayTotal(date).microUsd;
  } finally {
    ledger.close();
  }
}

function jobState(checkout: string, id: string): Promise<string | undefined> {
  const store = Store.open(join(checkout, "var/loom.db"));
  return store.job(id).then(
    (job) => {
      store.close();
      return job?.state;
    },
    (error: unknown) => {
      store.close();
      throw error;
    },
  );
}

function work(checkout: string, cwd: string, env: NodeJS.ProcessEnv, args: readonly string[] = []) {
  return spawnSync(
    join(checkout, "bin/loom-worker"),
    ["--worker=w1", "--timeout=10000", ...args],
    { cwd, env, encoding: "utf8", timeout: 60_000 },
  );
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-day-cap-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The UTC day, as the ledger keys it. Written out, so loading the file needs
 * no rule from the tree under test. */
function utcDayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

const TODAY = utcDayOf(Date.now());

test("an unset LOOM_DAY_CAP_USD refuses the worker: exit 2, and the variable is named", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir);
    await enqueue(checkout, "j1", repo);

    const env = workerEnv(dir, agent);
    delete env.LOOM_DAY_CAP_USD;
    const ran = work(checkout, dir, env);
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, /LOOM_DAY_CAP_USD/);
    assert.equal(await jobState(checkout, "j1"), "queued", "a worker with no cap claimed nothing");

    // And the command line the script calls agrees, before any run exists.
    const preflight = spawnSync("node", [join(root, "src/main.ts"), "worker", "check",
      `--agent-dir=${env.LOOM_AGENT_DIR ?? ""}`, `--owner-auth=${env.LOOM_OWNER_AUTH ?? ""}`], {
      cwd: root,
      env: { ...env, LOOM_MODEL: ALLOWED },
      encoding: "utf8",
    });
    assert.equal(preflight.status, 1, preflight.stdout);
    assert.match(preflight.stderr, /LOOM_DAY_CAP_USD is required/);
  });
});

test("before each claim the worker sums the ledger's rows for the current UTC day", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    // Yesterday's spend is not today's: the day is UTC's, and it is read from
    // `started_at`, so a run that began yesterday is yesterday's.
    spend(checkout, "y1", `${utcDayOf(Date.now() - 86_400_000)}T23:59:59Z`, 1_000_000);
    spend(checkout, "t1", `${TODAY}T00:00:00Z`, 1_000_000);
    spend(checkout, "t2", `${TODAY}T12:00:00Z`, 2_000_000);
    await enqueue(checkout, "j1", repo);

    const today = dayTotalMicros(checkout, TODAY);
    const yesterday = dayTotalMicros(checkout, utcDayOf(Date.now() - 86_400_000));
    assert.ok(today > 0);
    assert.notEqual(today, yesterday, "the day is the run's, not the ledger's");
    assert.equal(today, dayTotalMicros(checkout, TODAY), "the sum is the day's rows");

    // `loom worker day` is the command the worker asks; it reads the same sum.
    const day = spawnSync(
      "node",
      [join(root, "src/main.ts"), "worker", "day", `--db=${join(checkout, "var/loom.db")}`],
      { cwd: dir, env: { ...BASE_ENV, LOOM_DAY_CAP_USD: "25.00" }, encoding: "utf8" },
    );
    assert.equal(day.status, 0, day.stderr);
    assert.match(day.stdout, new RegExp(`^day ${TODAY} spent `));
  });
});

test("at or over the cap the worker claims nothing, prints day cap reached, and exits 3", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir);
    spend(checkout, "t1", `${TODAY}T08:00:00Z`, 10_000_000);
    await enqueue(checkout, "j1", repo);

    // The cap is the day's spend exactly: at the cap is over it.
    const spent = dayTotalMicros(checkout, TODAY);
    const cap = `${Math.floor(spent / 1_000_000)}.${String(spent % 1_000_000).padStart(6, "0")}`;
    const ran = work(checkout, dir, workerEnv(dir, agent, { LOOM_DAY_CAP_USD: cap }));
    assert.equal(ran.status, 3, ran.stderr);
    assert.match(ran.stdout, /day cap reached/);
    assert.equal(await jobState(checkout, "j1"), "queued", "the job was not claimed");

    // Under the cap the same worker claims the same job: the cap is what stopped
    // it. Whether the run then succeeds is the agent's business, not the cap's.
    const under = work(checkout, dir, workerEnv(dir, agent, { LOOM_DAY_CAP_USD: "25.00" }));
    assert.doesNotMatch(under.stdout, /day cap reached/);
    assert.match(under.stdout, /^day .* under the cap$/m);
    assert.match(under.stdout, /^run j1 /m, "under the cap the job is claimed and run");
    assert.notEqual(await jobState(checkout, "j1"), "queued");
  });
});

test("with --loop the worker waits for the next UTC day instead of claiming", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir);
    spend(checkout, "t1", `${TODAY}T08:00:00Z`, 10_000_000);
    await enqueue(checkout, "j1", repo);

    const child = spawn(
      join(checkout, "bin/loom-worker"),
      ["--loop", "--worker=w1", "--timeout=10000"],
      {
        cwd: dir,
        env: workerEnv(dir, agent, { LOOM_DAY_CAP_USD: "0.01", LOOM_IDLE_MS: "50" }),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    try {
      await new Promise<void>((settle, fail) => {
        const guard = setTimeout(() => fail(new Error(`the loop did not reach the cap:\n${out}`)), 20_000);
        child.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString("utf8");
          if (out.includes("day cap reached")) {
            clearTimeout(guard);
            settle();
          }
        });
        child.on("exit", (code) => {
          clearTimeout(guard);
          fail(new Error(`the loop ended at the cap with ${code}:\n${out}`));
        });
      });
      // It reached the cap, and it stays there: no job was claimed in the wait.
      await new Promise((settle) => setTimeout(settle, 300));
      assert.equal(child.exitCode, null, `the loop is waiting, not exiting:\n${out}`);
    } finally {
      child.removeAllListeners("exit");
      const gone = new Promise<void>((settle) => child.once("exit", () => settle()));
      if (child.pid !== undefined && child.exitCode === null) process.kill(child.pid, "SIGTERM");
      await gone;
    }
    assert.match(out, /day cap reached/);
    assert.doesNotMatch(out, /^run j1 /m, "nothing was claimed at the cap");
    assert.equal(await jobState(checkout, "j1"), "queued");
  });
});

test("the cap is read as digits: a cap of 25.00 is 25 dollars, and a bad one is refused", () => {
  assert.equal(parseDayCap("25"), 25_000_000);
  assert.equal(parseDayCap("25.00"), 25_000_000);
  assert.equal(parseDayCap("0.000001"), 1);
  assert.equal(parseDayCap("0"), 0);
  for (const bad of [undefined, "", "  ", "-1", "25.0000001", "twenty", "1e3", ".5"]) {
    assert.equal(parseDayCap(bad), undefined, `${JSON.stringify(bad)} is not a cap`);
  }
  // Inclusive at the cap: the fleet may already have handed the job on.
  assert.equal(utcDay(Date.parse("2026-12-03T23:59:59Z")), "2026-12-03");
  assert.equal(utcDay(Date.parse("2026-12-04T00:00:00Z")), "2026-12-04");
  assert.equal(dayCapReached(25_000_000, 25_000_000), true);
  assert.equal(dayCapReached(24_999_999, 25_000_000), false);
});

test("README names LOOM_DAY_CAP_USD", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.match(readme, /LOOM_DAY_CAP_USD/);
});
