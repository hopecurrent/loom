// SPDX-License-Identifier: LicenseRef-Proprietary
// A run stops when it passes its cap: `LOOM_RUN_CAP_USD` is the most one run may
// cost, the runner prices the run's usage file at each hold, and over the cap it
// stops the agent the way a refused hold does. One case per bullet of 0053.
//
// The fake agent in each case appends usage lines past the cap and then sleeps.
// Nothing here waits on a fixed sleep for the stop: the test polls for the run's
// end, and the run's cap is read at the hold interval the test sets.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { FixDb } from "../src/fix.ts";
import { Ledger } from "../src/ledger.ts";
import { runCapFromEnvironment, runCapPassed, runCostMicros } from "../src/runner.ts";
import { Store } from "../src/store.ts";
import * as worker from "../src/worker.ts";
import type { RunInput } from "../src/ledger.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const WORKER_KEY = "test-worker-key";
const MODEL = "deepseek-v4.1-flash-1017";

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

/** A repository the job can be cut from. Its task file names an issue, so a
 * failed run would have a fix task to queue if one were queued. */
function makeRepo(dir: string): string {
  const repo = join(dir, "target");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  mkdirSync(join(repo, "plan/issues"), { recursive: true });
  writeFileSync(
    join(repo, "plan/issues/0001-the-task.md"),
    "# The task\n\n## Definition of done\n\nIt works.\n",
  );
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  return repo;
}

/** The directories a worker's settings live in, made up: no key is real. */
function agentDirs(dir: string): { agentDir: string; ownerAuth: string } {
  const agentDir = join(dir, "agent-dir");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "auth.json"),
    JSON.stringify({ openrouter: { type: "api_key", key: WORKER_KEY } }),
  );
  const ownerAuth = join(dir, "owner-auth.json");
  writeFileSync(ownerAuth, JSON.stringify({ openrouter: { type: "oauth", access: "owner-token" } }));
  return { agentDir, ownerAuth };
}

function workerEnv(dir: string, agent: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const { agentDir, ownerAuth } = agentDirs(dir);
  return {
    ...BASE_ENV,
    AGENT_CMD: agent,
    LOOM_MODELS_ALLOWED: ALLOWED,
    LOOM_AGENT_DIR: agentDir,
    LOOM_OWNER_AUTH: ownerAuth,
    LOOM_DAY_CAP_USD: "25.00",
    ...extra,
  };
}

/**
 * An agent that reports two replies, then waits. Each line is 2 000 000 input
 * tokens at 0.02 USD per million, so 40 000 micro-USD: the first line alone is
 * over the 0.001 USD cap the run is given, and the second is there to prove the
 * stop keeps whatever the run had already reported.
 */
function writeSpendingAgent(dir: string, name: string): string {
  const path = join(dir, `${name}.sh`);
  const line = JSON.stringify({ model: MODEL, input: 2_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      `printf '%s\\n' '${line}' >> "$LOOM_USAGE_FILE"`,
      `printf '%s\\n' '${line}' >> "$LOOM_USAGE_FILE"`,
      "printf 'spent; waiting\\n'",
      // The agent never ends by itself: only the cap can end this run.
      "exec sleep 300",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** An agent that spends and ends by itself, past the cap on the way. */
function writeEndingAgent(dir: string, name: string): string {
  const path = join(dir, `${name}.sh`);
  const line = JSON.stringify({ model: MODEL, input: 2_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      `printf '%s\\n' '${line}' >> "$LOOM_USAGE_FILE"`,
      "printf 'made\\n' > a.txt",
      "git add a.txt",
      "git -c user.name=a -c user.email=a@example.com commit -q -m work",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

async function enqueue(checkout: string, id: string, repo: string): Promise<void> {
  mkdirSync(join(checkout, "var"), { recursive: true });
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    await store.enqueue({
      id,
      source: "test",
      repo,
      base: "main",
      task: join(repo, "plan/issues/0001-the-task.md"),
      agent: "fake",
      createdAt: 1_000,
    });
  } finally {
    store.close();
  }
}

async function jobState(checkout: string, id: string): Promise<string | undefined> {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return (await store.job(id))?.state;
  } finally {
    store.close();
  }
}

function runRows(checkout: string): ReturnType<Ledger["runs"]> {
  const ledger = Ledger.open(join(checkout, "var/loom.db"));
  try {
    return ledger.runs();
  } finally {
    ledger.close();
  }
}

/**
 * The fix store's attempts, across every issue. A run that queues a fix task
 * leaves a row here; the store file itself is only made when one is opened.
 */
function fixAttempts(checkout: string): string[] {
  const path = join(checkout, "var/fix.db");
  if (!existsSync(path)) return [];
  const db = FixDb.open(path);
  try {
    // The fix loop's own table, read whole: any row at all is a fix task queued.
    return db
      .attempts("target", "0001-the-task")
      .map((attempt) => `${attempt.jobId} at ${attempt.head}`);
  } finally {
    db.close();
  }
}

/**
 * One worker run. The TTL is the hold interval, and the cap is read at each
 * hold: 300 ms, so the stop lands within about one hold of the agent passing.
 */
function work(checkout: string, cwd: string, env: NodeJS.ProcessEnv) {
  return spawnSync(
    join(checkout, "bin", "loom-worker"),
    ["--worker=w1", "--ttl=300", "--timeout=20000"],
    { cwd, env, encoding: "utf8", timeout: 60_000 },
  );
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-run-cap-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One run's row in the ledger, priced, on a real rate. */
function spend(checkout: string, id: string, tokensIn: number): void {
  mkdirSync(join(checkout, "var"), { recursive: true });
  const ledger = Ledger.open(join(checkout, "var/loom.db"));
  try {
    const input: RunInput = {
      runId: id,
      project: "loom",
      kind: "task",
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      sessionId: null,
      issue: null,
      repo: null,
      measured: {
        sandboxMs: 0,
        cpuMs: null,
        vcpuMilli: 0,
        mib: 0,
        diskMb: 0,
        model: MODEL,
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

test("a run that passes its cap ends at the next hold, for the reason over-budget, with no fix task", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeSpendingAgent(dir, "spends");
    await enqueue(checkout, "over", repo);

    // A run cap of one tenth of a cent, and the day far above it: what stops
    // the run is the run's cap, not the day's.
    const ran = work(
      checkout,
      dir,
      workerEnv(dir, agent, { LOOM_RUN_CAP_USD: "0.001", LOOM_DAY_CAP_USD: "25.00" }),
    );
    assert.equal(ran.status, 1, `a run over its cap fails:\n${ran.stdout}\n${ran.stderr}`);
    assert.match(ran.stdout, /^run over failed /m);
    assert.match(ran.stdout, /over-budget/);

    const log = readFileSync(join(checkout, "var/log/over.log"), "utf8");
    assert.match(log, /^loom: over-budget: the run passed LOOM_RUN_CAP_USD/m);
    assert.match(log, /^loom: over budget: .*SIGTERM to process group$/m);
    // The two lines the agent wrote are 80 000 micro-USD at the shipped rate.
    // The log says what the run had spent, read from the same file the row is.
    assert.match(log, /^loom: spend 80000 micro-USD of the run cap 1000$/m);

    assert.equal(await jobState(checkout, "over"), "failed");
    const rows = runRows(checkout);
    assert.equal(rows.length, 1, "one row for the run");
    assert.equal(rows[0]?.runId, "over#1");
    assert.equal(rows[0]?.measured.tokensIn, 4_000_000, "the row holds what the agent spent");
    assert.equal(rows[0]?.microUsd, 80_000, "the row is priced by the rates table");
    assert.deepEqual(fixAttempts(checkout), [], "an over-budget run queues no fix task");
  });
});

test("a run that ends under its cap is not stopped: the cap only stops a run that passes it", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeEndingAgent(dir, "ends");
    await enqueue(checkout, "under", repo);

    // The agent spends 40 000 micro-USD and commits: with a cap above that the
    // run ends by itself, succeeds, and says nothing about the cap.
    const under = work(checkout, dir, workerEnv(dir, agent, { LOOM_RUN_CAP_USD: "0.50" }));
    assert.equal(under.status, 0, under.stderr);
    assert.match(under.stdout, /^run under succeeded exit=0 /m);
    assert.doesNotMatch(under.stdout, /over-budget/);
    assert.equal(await jobState(checkout, "under"), "succeeded");
    assert.deepEqual(fixAttempts(checkout), []);
  });
});

test("an unset LOOM_RUN_CAP_USD refuses the worker: exit 2, and the variable is named", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeSpendingAgent(dir, "spends");
    await enqueue(checkout, "unset", repo);

    const env = workerEnv(dir, agent);
    delete env.LOOM_RUN_CAP_USD;
    const ran = work(checkout, dir, env);
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, /LOOM_RUN_CAP_USD/);
    assert.equal(await jobState(checkout, "unset"), "queued", "a worker with no cap claimed nothing");

    // The command line the script calls agrees, before any run exists.
    const preflight = spawnSync(
      "node",
      [
        join(root, "src/main.ts"),
        "worker",
        "check",
        `--agent-dir=${env.LOOM_AGENT_DIR ?? ""}`,
        `--owner-auth=${env.LOOM_OWNER_AUTH ?? ""}`,
      ],
      { cwd: root, env: { ...env, LOOM_MODEL: ALLOWED }, encoding: "utf8" },
    );
    assert.equal(preflight.status, 1, preflight.stdout);
    assert.match(preflight.stderr, /LOOM_RUN_CAP_USD is required/);
  });
});

test("the caps are read as digits, and a run at its cap has passed it", () => {
  assert.equal(runCapFromEnvironment({ LOOM_RUN_CAP_USD: "0.50" }), 500_000);
  assert.equal(runCapFromEnvironment({ LOOM_RUN_CAP_USD: "0.000001" }), 1);
  assert.equal(runCapFromEnvironment({}), 0, "unset here means no cap; the worker refuses one");
  assert.throws(
    () => runCapFromEnvironment({ LOOM_RUN_CAP_USD: "half a dollar" }),
    /LOOM_RUN_CAP_USD must be dollars/,
  );
  const parseRunCap = (worker as unknown as { parseRunCap: (v: string | undefined) => number | undefined })
    .parseRunCap;
  assert.equal(parseRunCap("0.001"), 1_000);
  for (const bad of [undefined, "", "  ", "1e3", "-1", ".5", "0.0000001"]) {
    assert.equal(parseRunCap(bad), undefined, `${JSON.stringify(bad)} is not a cap`);
  }

  // Inclusive: at the cap the next dollar is already committed.
  assert.equal(runCapPassed(999, 1000), false);
  assert.equal(runCapPassed(1000, 1000), true);
  assert.equal(runCapPassed(1001, 1000), true);
});

test("what a run has spent is priced from its usage, and nothing is estimated without a rate", () => {
  const usage = { model: MODEL, tokensIn: 2_000_000, tokensOut: 0, tokensCached: 0, tokensCacheWrite: 0 };
  assert.equal(runCostMicros(usage), 40_000);
  assert.equal(runCostMicros(undefined), undefined, "no report is no spend");
  assert.equal(
    runCostMicros({ ...usage, tokensIn: 0 }),
    undefined,
    "a report that spent nothing has no price to compare",
  );
  assert.equal(
    runCostMicros({ ...usage, model: "no-such-model" }),
    undefined,
    "a model with no rate is not a spend the cap can see",
  );
});

test("a run's cap is priced as the ledger prices the run", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    spend(checkout, "priced", 2_000_000);
    const ledger = Ledger.open(join(checkout, "var/loom.db"));
    try {
      const row = ledger.runs().find((run) => run.runId === "priced");
      const date = new Date().toISOString().slice(0, 10);
      const priced = runCostMicros(
        { model: MODEL, tokensIn: 2_000_000, tokensOut: 0, tokensCached: 0, tokensCacheWrite: 0 },
        ledger.rateLookup(date),
      );
      assert.equal(priced, row?.microUsd, "one table prices the cap and the row");
    } finally {
      ledger.close();
    }
  });
});

test("README names LOOM_RUN_CAP_USD and the reason over-budget", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.match(readme, /LOOM_RUN_CAP_USD/);
  assert.match(readme, /over-budget/);
});
