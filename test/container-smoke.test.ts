// SPDX-License-Identifier: LicenseRef-Proprietary
// One real run: a worker claims one job, `deploy/agent-container.sh` runs the
// agent in a container, and the run leaves a commit and no container behind.
//
// The cases in `container-agent.test.ts` read the script's arguments from a
// stand-in `docker`: they prove the mounts, the environment and the stop, and
// they start nothing. This case is the one that starts a container, and it
// spends a real model call, so it runs only when the principal asks for it with
// `LOOM_CONTAINER_SMOKE=1`. Without that it skips, and `./checks` holds it
// skipped.
//
// The job is enqueued on a clone of this checkout with a fake brief, and
// `bin/loom-worker` runs it the way a deployment runs a worker: same script,
// same preflight, same runner. The image is the deployment's, pinned by digest;
// the key is the worker's own `auth.json`; the runtime is colima's.
//
// What it asks at the end is that the job's branch in the clone holds a commit
// that is not its base, and that `docker ps -a` shows no `loom-` container: a
// run that ends leaves nothing behind, and the script's `--rm` is what does
// that.
//
//   LOOM_CONTAINER_SMOKE=1 node --test test/container-smoke.test.ts
//
// The deployment's settings are read from the environment, because they are
// this box's paths and the key belongs nowhere in the tree:
//
//   LOOM_WORKER_IMAGE   the image, by digest             (required)
//   LOOM_SPEC_DIR       the spec checkout               (required)
//   LOOM_AGENT_RULES    AGENT-RULES.md                  (required)
//   LOOM_AGENT_DIR      the worker's auth.json and settings.json (default <checkout>/var/agent)
//   LOOM_SMOKE_MODEL    the model the run uses          (default deepseek/deepseek-v4.1-flash-1017)
//   LOOM_CONTAINER_SMOKE_TIMEOUT_MS  the run's limit     (default 900000)
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const checkout = dirname(dirname(fileURLToPath(import.meta.url)));

const enabled = (process.env.LOOM_CONTAINER_SMOKE ?? "") === "1";
const skip = enabled
  ? false
  : "set LOOM_CONTAINER_SMOKE=1 to run one job in a real container";

/**
 * The brief the run is given. A fake one: one file, one commit, and stop. It
 * names no check, because the gate is not this case's question.
 */
const BRIEF = `# A smoke run, and one commit

This is a smoke test, not work. Read it, do exactly what it says, and stop.

## What to build

Create a file named \`SMOKE.md\` in this worktree, holding one line:

    a smoke run

Commit it on the branch this worktree is on. Do not make a branch, do not
switch to another one, and do not push.

## Definition of done

\`SMOKE.md\` is committed on the current branch.
`;

/** A git that writes nothing of the desk's: no global config, no hook. */
const GIT_ENV: NodeJS.ProcessEnv = { ...process.env };
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"]) {
  delete GIT_ENV[name];
}
GIT_ENV.GIT_CONFIG_GLOBAL = "/dev/null";
GIT_ENV.GIT_CONFIG_NOSYSTEM = "1";
GIT_ENV.GIT_TERMINAL_PROMPT = "0";
GIT_ENV.GIT_AUTHOR_NAME = "loom-smoke";
GIT_ENV.GIT_AUTHOR_EMAIL = "loom-smoke@example.com";
GIT_ENV.GIT_COMMITTER_NAME = "loom-smoke";
GIT_ENV.GIT_COMMITTER_EMAIL = "loom-smoke@example.com";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", env: GIT_ENV }).trim();
}

/** The value of a setting, or the default; an empty value means unset. */
function setting(name: string, fallback: string): string {
  const value = (process.env[name] ?? "").trim();
  return value === "" ? fallback : value;
}

/**
 * A clone of this checkout with one commit `main`, and the brief in it. The
 * run's worktree is made from this, so the repository the agent works in is
 * this one and nothing of the desk outside it.
 */
function makeClone(dir: string): string {
  const clone = join(dir, "repo");
  mkdirSync(clone, { recursive: true });
  cpSync(checkout, clone, {
    recursive: true,
    filter: (source: string) => !/[\\/](\.git|node_modules|var|spec)$/.test(source),
  });
  writeFileSync(join(clone, "SMOKE-BRIEF.md"), BRIEF);
  git(clone, ["init", "-q", "-b", "main"]);
  git(clone, ["add", "-A"]);
  git(clone, ["commit", "-q", "-m", "base"]);
  return clone;
}

/** What the worker is started with: the deployment's settings, and no more. */
function workerEnvironment(paths: {
  agentDir: string;
  spec: string;
  rules: string;
  image: string;
  model: string;
}): NodeJS.ProcessEnv {
  return {
    ...GIT_ENV,
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    AGENT_CMD: join(checkout, "deploy/agent-container.sh"),
    LOOM_AGENT_DIR: paths.agentDir,
    LOOM_SPEC_DIR: paths.spec,
    LOOM_AGENT_RULES: paths.rules,
    LOOM_WORKER_IMAGE: paths.image,
    LOOM_AGENT_BIN: "pi",
    LOOM_MODEL: paths.model,
    LOOM_THINKING: "off",
    LOOM_MODELS_ALLOWED: paths.model,
    LOOM_DAY_CAP_USD: "1.00",
    LOOM_RUN_CAP_USD: "1.00",
  };
}

/** The `loom-` containers the runtime knows about, running or not. */
function loomContainers(): string[] {
  const ran = spawnSync("docker", ["ps", "-a", "--filter", "name=loom-", "--format", "{{.Names}}"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(ran.status, 0, `docker ps -a: ${ran.stderr}`);
  return ran.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

/** Run a command in the smoke's own directory, and hand back what it said. */
function run(cwd: string, command: string, args: readonly string[], env: NodeJS.ProcessEnv) {
  return spawnSync(command, [...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
}

test("one job runs in a real container, leaves a commit, and leaves no container", { skip }, async () => {
  const image = setting("LOOM_WORKER_IMAGE", "");
  assert.match(
    image,
    /@sha256:[0-9a-f]{64}$/,
    "LOOM_WORKER_IMAGE names the image by digest: a tag moves, and the run must be the image the deployment chose",
  );
  const agentDir = resolve(setting("LOOM_AGENT_DIR", join(checkout, "var/agent")));
  const spec = setting("LOOM_SPEC_DIR", "");
  const rules = setting("LOOM_AGENT_RULES", "");
  assert.ok(existsSync(join(agentDir, "auth.json")), `${agentDir}/auth.json is the worker's key`);
  assert.ok(spec !== "" && existsSync(spec), "LOOM_SPEC_DIR names the spec checkout the run reads");
  assert.ok(rules !== "" && existsSync(rules), "LOOM_AGENT_RULES names the rules file the run reads");
  const model = setting("LOOM_SMOKE_MODEL", "deepseek/deepseek-v4.1-flash-1017");

  const dir = mkdtempSync(join(tmpdir(), "loom-container-smoke-"));
  try {
    // A worker keeps its state under the directory it is started in: the store,
    // the worktree, the log and the ledger are all here, and the checkout this
    // case runs from is written nowhere.
    const home = join(dir, "loom");
    mkdirSync(home, { recursive: true });
    const repo = makeClone(dir);

    // The job's repo is the clone's path, by the store's own rule: a name that
    // is not a directory is looked for under `var/repos`.
    const enqueued = run(
      home,
      join(checkout, "bin/loom"),
      ["enqueue", "--id=smoke", `--repo=${repo}`, "--task=SMOKE-BRIEF.md"],
      GIT_ENV,
    );
    assert.equal(enqueued.status, 0, `enqueue: ${enqueued.stderr}`);

    // The run: the worker program, one job, and the container script behind it.
    const env = workerEnvironment({ agentDir, spec: resolve(spec), rules: resolve(rules), image, model });
    const timeoutMs = Number(setting("LOOM_CONTAINER_SMOKE_TIMEOUT_MS", "900000"));
    const ran = spawn(
      join(checkout, "bin/loom-worker"),
      ["--worker=smoke", `--timeout=${timeoutMs}`],
      { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    ran.stdout.setEncoding("utf8");
    ran.stderr.setEncoding("utf8");
    ran.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    ran.stderr.on("data", (chunk: string) => {
      err += chunk;
    });
    const closed = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((settle) => {
      ran.on("close", (code, signal) => {
        settle({ code, signal });
      });
    });

    const logPath = join(home, "var/log/smoke.log");
    const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    const said = `${out}${err}${log}`;
    assert.equal(closed.signal, null, "the worker ends by itself, not by a signal");
    assert.equal(closed.code, 0, `the worker exits 0:\n${said}`);
    assert.match(log, /loom: exit 0 /, `the run's log is the runner's:\n${said}`);

    // The branch holds a commit of the run's, in the clone the worktree came
    // from: a run whose work is only in the worktree has not left the work.
    const tip = git(repo, ["rev-parse", "--verify", "refs/heads/job/smoke"]);
    const base = git(repo, ["rev-parse", "--verify", "refs/heads/main"]);
    assert.notEqual(tip, base, "the job's branch moved off its base");
    const changed = git(repo, ["diff", "--name-only", `${base}..${tip}`]);
    assert.match(changed, /^SMOKE\.md$/m, `the run's commit holds SMOKE.md, not ${JSON.stringify(changed)}`);

    // No container of the run's is left, running or stopped.
    assert.deepEqual(loomContainers(), [], "docker ps -a shows no loom- container afterwards");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
