// SPDX-License-Identifier: LicenseRef-Proprietary
// The agent command that runs a job on a GitHub runner.
//
// `deploy/agent-github.sh` starts the workflow, waits for its run, brings back
// the artifact, and moves the worktree's branch to the commit the run pushed.
// A stop cancels the run. Every case here answers from a stand-in `gh` program
// named in `LOOM_GH_BIN`: the stand-in records each call and reads prepared
// files, so no network and no GitHub account is needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, "deploy/agent-github.sh");

const GIT_ENV: NodeJS.ProcessEnv = { ...process.env };
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"]) {
  delete GIT_ENV[name];
}
GIT_ENV.GIT_AUTHOR_NAME = "loom-test";
GIT_ENV.GIT_AUTHOR_EMAIL = "loom-test@example.com";
GIT_ENV.GIT_COMMITTER_NAME = "loom-test";
GIT_ENV.GIT_COMMITTER_EMAIL = "loom-test@example.com";
GIT_ENV.GIT_CONFIG_GLOBAL = "/dev/null";
GIT_ENV.GIT_CONFIG_NOSYSTEM = "1";
GIT_ENV.GIT_TERMINAL_PROMPT = "0";

/** Run git in `cwd`, without the variables a hook leaves behind. */
function git(cwd: string, ...args: string[]): Promise<string> {
  return new Promise<string>((settle, fail) => {
    const child = spawn("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env: GIT_ENV });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.stderr.on("data", (chunk: string) => (err += chunk));
    child.on("close", (code) => {
      if (code !== 0) fail(new Error(`git ${args.join(" ")}: ${err}`));
      else settle(out.trim());
    });
  });
}

/** A commit on the repository at `dir`, and its id. */
async function commit(dir: string, body: string): Promise<string> {
  writeFileSync(join(dir, "work.txt"), body);
  await git(dir, "add", "-A");
  await git(dir, "commit", "--quiet", "-m", "chore: work");
  return git(dir, "rev-parse", "HEAD");
}

interface Fixture {
  dir: string;
  origin: string;
  seed: string;
  tree: string;
  log: string;
  usage: string;
  task: string;
  calls: string;
  /** The commit `job/<id>` names on the remote. */
  jobCommit: string;
  base: string;
}

/**
 * A temporary remote, a temporary worktree cloned from it, a log, a usage file,
 * and a stand-in `gh`. `mode` says what the run does: `success`, `failure`, or
 * `none` for a dispatch that never appears in the run list. `stop` makes the
 * status request leave the run in progress, so the test can send `SIGTERM`
 * while the script polls.
 */
async function build(mode: "success" | "failure" | "none", stop = false): Promise<Fixture> {
  const id = "0104-test";
  const dir = mkdtempSync(join(tmpdir(), "loom-agent-github-"));
  const origin = join(dir, "origin.git");
  const seed = join(dir, "seed");
  mkdirSync(seed, { recursive: true });
  const f: Fixture = {
    dir,
    origin,
    seed,
    tree: join(dir, "tree"),
    log: join(dir, "run.log"),
    usage: join(dir, "usage.jsonl"),
    task: "",
    calls: join(dir, "calls.txt"),
    jobCommit: "",
    base: "",
  };
  await git(seed, "init", "--quiet", "-b", "main");
  await commit(seed, "one");
  await commit(seed, "two");
  await git(f.dir, "init", "--quiet", "--bare", "-b", "main", f.origin);
  await git(seed, "remote", "add", "origin", f.origin);
  await git(seed, "push", "--quiet", "origin", "main");
  await git(seed, "checkout", "--quiet", "-b", `job/${id}`);
  f.jobCommit = await commit(seed, "the run's work");
  await git(seed, "push", "--quiet", "origin", `job/${id}`);
  await git(seed, "checkout", "--quiet", "main");

  await git(f.dir, "clone", "--quiet", f.origin, f.tree);
  f.base = await git(f.tree, "rev-parse", "HEAD");
  mkdirSync(join(f.tree, "plan", "issues"), { recursive: true });
  f.task = join(f.tree, "plan", "issues", "the-task.md");
  writeFileSync(f.task, "do the work\n");
  writeFileSync(f.log, "");
  writeFileSync(f.usage, "");
  writeFileSync(f.calls, "");

  // The stand-in: one line per call, and an answer from the prepared files.
  const prepared = join(f.dir, "prepared");
  mkdirSync(prepared, { recursive: true });
  if (mode !== "none") {
    writeFileSync(join(prepared, "run-id"), "4242\n");
  }
  writeFileSync(join(prepared, "conclusion"), `${mode === "success" ? "success" : "failure"}\n`);
  if (stop) writeFileSync(join(prepared, "stop"), "1\n");
  writeFileSync(join(prepared, "status"), stop ? "in_progress\n" : "completed\n");
  const gh = join(f.dir, "gh");
  writeFileSync(
    gh,
    `#!/usr/bin/env bash
prepared="${prepared}"
printf '%s\\n' "$*" >>"${f.calls}"
case "$1 $2" in
  "workflow run") exit 0 ;;
  "run list")
    if [ -f "$prepared/run-id" ]; then cat "$prepared/run-id"; fi
    exit 0 ;;
  "run view")
    case "$*" in
      *--json\\ status*) cat "$prepared/status"; exit 0 ;;
      *--json\\ conclusion*) cat "$prepared/conclusion"; exit 0 ;;
      *--json\\ url*) printf 'https://github.com/o/r/actions/runs/4242\\n'; exit 0 ;;
    esac
    exit 1 ;;
  "run download")
    if [ -f "$prepared/run-id" ]; then
      printf '%s\\n' '{"type":"usage","model":"anthropic/claude-sonnet-5.5","input":10,"output":2,"cacheRead":0,"cacheWrite":0}' >"$prepared/usage.jsonl"
      printf '%s\\n' 'the agent said this' >"$prepared/agent.log"
      # The artifact's two files land in the directory the script names.
      dest=""
      while [ $# -gt 0 ]; do
        case "$1" in --dir) dest="$2"; shift 2 ;; *) shift ;; esac
      done
      cp "$prepared/usage.jsonl" "$prepared/agent.log" "$dest/"
      exit 0
    fi
    exit 1 ;;
  "run cancel") exit 0 ;;
esac
exit 1
`,
    { encoding: "utf8" },
  );
  chmodSync(gh, 0o755);
  return f;
}

function environmentFor(f: Fixture, overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...GIT_ENV };
  for (const name of ["AGENT_CMD", "LOOM_JOB_ID", "LOOM_MODEL", "LOOM_THINKING", "LOOM_USAGE_FILE", "LOOM_GH_BIN", "LOOM_GH_WORKFLOW", "LOOM_GH_POLL_SECONDS", "LOOM_GH_RUN_WAIT_SECONDS"]) {
    delete env[name];
  }
  return {
    ...env,
    LOOM_JOB_ID: "0104-test",
    LOOM_MODEL: "claude-sonnet-5.5",
    LOOM_THINKING: "off",
    LOOM_USAGE_FILE: f.usage,
    LOOM_GH_BIN: join(f.dir, "gh"),
    LOOM_GH_WORKFLOW: "loom-job.yml",
    LOOM_GH_POLL_SECONDS: "0",
    LOOM_GH_RUN_WAIT_SECONDS: "1",
    ...overrides,
  };
}

interface Ran {
  status: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

function run(f: Fixture, overrides: NodeJS.ProcessEnv = {}, onStart?: (child: ReturnType<typeof spawn>) => void): Promise<Ran> {
  return new Promise<Ran>((settle) => {
    const child = spawn(script, [f.tree, f.task, f.log], { cwd: f.tree, env: environmentFor(f, overrides) });
    onStart?.(child);
    let stderr = "";
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    child.on("close", (status, signal) => settle({ status, signal, stderr }));
  });
}

function calls(f: Fixture): string[] {
  if (!existsSync(f.calls)) return [];
  return readFileSync(f.calls, "utf8").split("\n").filter((line) => line !== "");
}

function body(path: string): string {
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8");
}

async function pollUntil(check: () => boolean, limitMs: number): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("the condition did not hold in time");
    await new Promise<void>((settle) => {
      setTimeout(settle, 20);
    });
  }
}

test("a successful run leaves the worktree at the commit of job/<job id> on the remote", async () => {
  const f = await build("success");
  try {
    const ran = await run(f);
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(await git(f.tree, "rev-parse", "HEAD"), f.jobCommit);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the stand-in receives the five inputs with the right values", async () => {
  const f = await build("success");
  try {
    const ran = await run(f);
    assert.equal(ran.status, 0, ran.stderr);
    const dispatched = calls(f).find((line) => line.startsWith("workflow run "));
    assert.ok(dispatched !== undefined, `no dispatch among ${JSON.stringify(calls(f))}`);
    assert.match(dispatched, /loom-job\.yml/);
    assert.match(dispatched, /job=0104-test/);
    assert.match(dispatched, new RegExp(`base=${f.base}`));
    assert.match(dispatched, /task=plan\/issues\/the-task\.md/);
    assert.match(dispatched, /model=claude-sonnet-5\.5/);
    assert.match(dispatched, /thinking=off/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the artifact's usage lines reach the usage file and its log text the log file", async () => {
  const f = await build("success");
  try {
    const ran = await run(f);
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(body(f.usage), /"input":10/);
    assert.match(body(f.log), /the agent said this/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("a run that failed gives exit status 1, names the conclusion, and the branch stays put", async () => {
  const f = await build("failure");
  try {
    const before = await git(f.tree, "rev-parse", "HEAD");
    const ran = await run(f);
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /failure/);
    assert.equal(await git(f.tree, "rev-parse", "HEAD"), before);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("when no run appears the script exits 1 and names the job", async () => {
  const f = await build("none");
  try {
    const ran = await run(f);
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /0104-test/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("a SIGTERM while polling cancels the run and exits 143, keeping the usage lines", async () => {
  const f = await build("success", true);
  try {
    const child = spawn(script, [f.tree, f.task, f.log], { cwd: f.tree, env: environmentFor(f) });
    let stderr = "";
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    await pollUntil(() => calls(f).some((line) => line.startsWith("run view")), 20000);
    child.kill("SIGTERM");
    const status = await new Promise<number | null>((settle) => {
      child.on("close", (code) => settle(code));
    });
    assert.equal(status, 143, stderr);
    assert.ok(calls(f).some((line) => line.startsWith("run cancel")), JSON.stringify(calls(f)));
    assert.match(body(f.usage), /"input":10/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("a missing LOOM_JOB_ID and a missing LOOM_MODEL each exit 2 and name the setting", async () => {
  const f = await build("success");
  try {
    const noJob = await run(f, { LOOM_JOB_ID: "" });
    assert.equal(noJob.status, 2);
    assert.match(noJob.stderr, /LOOM_JOB_ID/);
    const noModel = await run(f, { LOOM_MODEL: "" });
    assert.equal(noModel.status, 2);
    assert.match(noModel.stderr, /LOOM_MODEL/);
    assert.deepEqual(calls(f), [], "the stand-in must not be asked to dispatch");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
