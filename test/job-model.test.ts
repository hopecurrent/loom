// SPDX-License-Identifier: LicenseRef-Proprietary
// A job names the model it runs (`JOB-model`, 0063). The model used to come
// from the worker's environment alone, and so the wrong model ran on 3 Dec.
// One case per bullet of the brief:
//
//  - a job gains `model`, and `loom enqueue` takes `--model=ID`, optional.
//  - with a model on the job, the worker runs that model; with none it runs
//    `LOOM_MODEL`.
//  - a job whose model is outside `LOOM_MODELS_ALLOWED` is refused, and spends
//    nothing.
//  - a run whose usage names another model fails for `configuration`.
//
// The agent here is a script: it prints the model it was told to use, writes a
// usage line naming that model, and commits. Nothing waits on a sleep.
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
import { Store } from "../src/store.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const PRO = "deepseek/deepseek-v4-pro";
const ALLOWED = `${FLASH},${PRO}`;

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

const TASK = "plan/issues/0001-the-task.md";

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

/**
 * The model a usage line names: what the agent was told, without the provider
 * prefix, as `deploy/agent.sh` reports it.
 */
const BARE = '${LOOM_MODEL##*/}';

/**
 * An agent that reports the model it was told to use, writes a usage line
 * naming that same model, and commits, so a run that starts ends green.
 */
function writeAgent(dir: string): string {
  const path = join(dir, "agent.sh");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      `printf 'model=%s\\n' "$LOOM_MODEL"`,
      `printf '{"model":"%s","input":10,"output":2,"cacheRead":0,"cacheWrite":0}\\n' "${BARE}" >> "$LOOM_USAGE_FILE"`,
      "printf 'made\\n' > made.txt",
      "git add made.txt",
      "git -c user.name=a -c user.email=a@example.com commit -q -m work",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** An agent that reports a fixed model in its usage line, whatever it is told. */
function writeReportingAgent(dir: string, model: string): string {
  const path = join(dir, "reporting.sh");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "set -eu",
      `printf 'model=%s\\n' "$LOOM_MODEL"`,
      `printf '{"model":"${model}","input":10,"output":2,"cacheRead":0,"cacheWrite":0}\\n' >> "$LOOM_USAGE_FILE"`,
      "printf 'made\\n' > made.txt",
      "git add made.txt",
      "git -c user.name=a -c user.email=a@example.com commit -q -m work",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** An agent that leaves a mark when it is started, so a test can say it never ran. */
function writeMarkingAgent(dir: string): { agent: string; mark: string } {
  const mark = join(dir, "started");
  const path = join(dir, "marking.sh");
  writeFileSync(path, ["#!/bin/sh", "set -eu", `printf 'ran\\n' > ${JSON.stringify(mark)}`, ""].join("\n"));
  chmodSync(path, 0o755);
  return { agent: path, mark };
}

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
    LOOM_MODEL: FLASH,
    LOOM_MODELS_ALLOWED: ALLOWED,
    LOOM_DAY_CAP_USD: "25.00",
    LOOM_RUN_CAP_USD: "0.50",
    LOOM_AGENT_DIR: agentDir,
    LOOM_OWNER_AUTH: ownerAuth,
    ...extra,
  };
}

/** Enqueue through the command line, so `--model` is what the test covers. */
function enqueue(
  checkout: string,
  job: { id: string; repo: string; model?: string },
): { status: number | null; err: string } {
  const args = [
    join(checkout, "src/main.ts"),
    "enqueue",
    `--id=${job.id}`,
    `--repo=${job.repo}`,
    `--task=${TASK}`,
    "--agent=fake",
  ];
  if (job.model !== undefined) args.push(`--model=${job.model}`);
  const ran = spawnSync("node", args, { cwd: checkout, env: BASE_ENV, encoding: "utf8" });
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

async function jobState(checkout: string, id: string): Promise<string | undefined> {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return (await store.job(id))?.state;
  } finally {
    store.close();
  }
}

async function jobModel(checkout: string, id: string): Promise<string | null | undefined> {
  const store = Store.open(join(checkout, "var/loom.db"));
  try {
    return (await store.job(id))?.model;
  } finally {
    store.close();
  }
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-job-model-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a job gains its model from --model, and a job that names none reads as null", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);

    const named = enqueue(checkout, { id: "named", repo, model: PRO });
    assert.equal(named.status, 0, named.err);
    assert.equal(await jobModel(checkout, "named"), PRO, "the job carries the model it names");

    // The flag is optional: a job that leaves it out names no model.
    const plain = enqueue(checkout, { id: "plain", repo });
    assert.equal(plain.status, 0, plain.err);
    assert.equal(await jobModel(checkout, "plain"), null, "an optional flag leaves the field empty");
  });
});

test("the worker runs the job's model, and LOOM_MODEL for a job that names none", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const agent = writeAgent(dir);
    const env = workerEnv(dir, agent);

    assert.equal(enqueue(checkout, { id: "named", repo, model: PRO }).status, 0);
    const named = work(checkout, dir, env);
    assert.equal(named.status, 0, `${named.stdout}\n${named.stderr}`);
    const namedLog = readFileSync(join(checkout, "var/log/named.log"), "utf8");
    assert.match(namedLog, new RegExp(`^model=${PRO}$`, "m"), "the job's model reached the agent");
    assert.equal(await jobState(checkout, "named"), "succeeded");

    // The same worker, with no model on the job: LOOM_MODEL is what runs.
    assert.equal(enqueue(checkout, { id: "plain", repo }).status, 0);
    const plain = work(checkout, dir, env);
    assert.equal(plain.status, 0, `${plain.stdout}\n${plain.stderr}`);
    const plainLog = readFileSync(join(checkout, "var/log/plain.log"), "utf8");
    assert.match(plainLog, new RegExp(`^model=${FLASH}$`, "m"), "with none, LOOM_MODEL as today");
    assert.equal(await jobState(checkout, "plain"), "succeeded");
  });
});

test("a job whose model is outside LOOM_MODELS_ALLOWED is refused, and spends nothing", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    const { agent, mark } = writeMarkingAgent(dir);

    // Inside the list the deployment allows, so the enqueue itself is fine.
    const outside = "openai/gpt-5";
    assert.equal(enqueue(checkout, { id: "outside", repo, model: outside }).status, 0);
    assert.equal(await jobModel(checkout, "outside"), outside);

    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 1, `${ran.stdout}\n${ran.stderr}`);
    assert.match(ran.stdout, /^run outside failed /m);
    assert.match(ran.stdout, /configuration/);

    const log = readFileSync(join(checkout, "var/log/outside.log"), "utf8");
    assert.match(log, /^loom: configuration: model .* is not in LOOM_MODELS_ALLOWED/m);
    assert.doesNotMatch(log, /^model=/m, "the agent never started");
    assert.equal(existsSync(mark), false, "no token was spent");
    assert.equal(await jobState(checkout, "outside"), "failed");
  });
});

test("a run whose usage names another model fails for configuration", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    // The job names the pro model; the deployment's agent answers with flash,
    // which is what "the wrong model ran" looks like in the usage lines.
    const agent = writeReportingAgent(dir, FLASH);

    assert.equal(enqueue(checkout, { id: "differs", repo, model: PRO }).status, 0);
    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 1, `${ran.stdout}\n${ran.stderr}`);
    assert.match(ran.stdout, /^run differs failed /m);
    assert.match(ran.stdout, /configuration/);

    const log = readFileSync(join(checkout, "var/log/differs.log"), "utf8");
    assert.match(log, new RegExp(`^loom: configuration: the job names model ${PRO}; the run reported ${FLASH}$`, "m"));
    assert.equal(await jobState(checkout, "differs"), "failed");
  });
});

test("a run whose usage names the job's model, in the other form, is not a difference", async () => {
  await withTemp(async (dir) => {
    const checkout = makeCheckout(dir);
    const repo = makeRepo(dir);
    // The usage line names the bare id; the job names it with its provider.
    const agent = writeReportingAgent(dir, "deepseek-v4-pro");

    assert.equal(enqueue(checkout, { id: "same", repo, model: PRO }).status, 0);
    const ran = work(checkout, dir, workerEnv(dir, agent));
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.equal(await jobState(checkout, "same"), "succeeded");
  });
});
