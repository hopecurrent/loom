// SPDX-License-Identifier: LicenseRef-Proprietary
// The agent script starts a container that holds only what the run needs.
//
// The defect this covers: the deployment's agent script ran the agent on the
// desk, where its agent directory reached the owner's own `~/.pi/agent` and
// every repository the desk holds. `deploy/agent-container.sh` runs the agent
// in a container and mounts five things and no others: the worktree, the bare
// clone, the worker's `auth.json` and `settings.json`, the spec, and
// AGENT-RULES.md. The container runtime is a stand-in that records its
// arguments, so this test runs anywhere and starts no container.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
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

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, "deploy/agent-container.sh");

/** The variables a run's environment carries, which a test sets for itself. */
const RUN_ENV = [
  "LOOM_JOB_ID",
  "LOOM_REPO",
  "LOOM_SPEC_DIR",
  "LOOM_AGENT_RULES",
  "LOOM_AGENT_DIR",
  "LOOM_WORKER_IMAGE",
  "LOOM_AGENT_BIN",
  "LOOM_USAGE_FILE",
  "LOOM_MODEL",
  "LOOM_THINKING",
];

/** The image a deployment pins: a repository and a digest, never a tag. */
const PINNED_IMAGE = `loom-worker@sha256:${"a".repeat(64)}`;

/**
 * A stand-in for `docker` that records its arguments, one per line, and prints
 * what the agent would print. It never starts anything.
 *
 * Each call is also appended whole to `calls`, one line per call, so a call the
 * `argv` file has already been overwritten by is still there. With
 * `FAKE_DOCKER_WAITS=1` a `run` call is a container that keeps running until a
 * `stop` call takes it away.
 */
const FAKE_DOCKER = `#!/bin/sh
log="\${FAKE_DOCKER_LOG:?}"
: >"$log/argv"
for arg in "$@"; do printf '%s\\n' "$arg" >>"$log/argv"; done
printf '%s\\n' "$*" >>"$log/calls"
if [ "\${1:-}" = "run" ]; then
  if [ -n "\${FAKE_DOCKER_REPLIES:-}" ]; then cat "$FAKE_DOCKER_REPLIES"; fi
  if [ "\${FAKE_DOCKER_WAITS:-}" = "1" ]; then
    while [ ! -f "$log/stopped" ]; do sleep 0.05; done
  fi
fi
if [ "\${1:-}" = "stop" ]; then : >"$log/stopped"; fi
exit 0
`;

interface Rig {
  dir: string;
  bin: string;
  log: string;
  tree: string;
  repo: string;
  agentDir: string;
  spec: string;
  rules: string;
  task: string;
  usage: string;
  env: (extra?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

/** A rig's directory and the paths in it, made fresh, with nothing run yet. */
function makeRig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "loom-container-agent-"));
  {
    const bin = join(dir, "bin");
    const log = join(dir, "log");
    mkdirSync(bin);
    mkdirSync(log);
    writeFileSync(join(bin, "docker"), FAKE_DOCKER);
    chmodSync(join(bin, "docker"), 0o755);

    const tree = join(dir, "work", "j1");
    const repo = join(dir, "repos", "app.git");
    const agentDir = join(dir, "agent");
    const spec = join(dir, "spec");
    const rules = join(dir, "AGENT-RULES.md");
    const task = join(tree, "TASK.md");
    const usage = join(dir, "usage.jsonl");
    for (const made of [tree, repo, agentDir, spec]) mkdirSync(made, { recursive: true });
    writeFileSync(join(agentDir, "auth.json"), "{}\n");
    writeFileSync(join(agentDir, "settings.json"), "{}\n");
    writeFileSync(rules, "the rules\n");
    writeFileSync(task, "do the work\n");
    writeFileSync(usage, "");

    const rigEnv = (extra: NodeJS.ProcessEnv = {}) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        FAKE_DOCKER_LOG: log,
        LOOM_JOB_ID: "j1",
        LOOM_REPO: repo,
        LOOM_SPEC_DIR: spec,
        LOOM_AGENT_RULES: rules,
        LOOM_AGENT_DIR: agentDir,
        LOOM_WORKER_IMAGE: PINNED_IMAGE,
        LOOM_AGENT_BIN: "pi",
        LOOM_USAGE_FILE: usage,
        LOOM_MODEL: "deepseek/deepseek-v4.1-flash-1017",
        LOOM_THINKING: "off",
        GIT_AUTHOR_NAME: "loom-test",
        GIT_AUTHOR_EMAIL: "loom-test@example.com",
        GIT_COMMITTER_NAME: "loom-test",
        GIT_COMMITTER_EMAIL: "loom-test@example.com",
        ...extra,
      };
      for (const name of RUN_ENV) {
        if (extra[name] === undefined) continue;
        if (extra[name] === "") delete env[name];
      }
      return env;
    };

    return { dir, bin, log, tree, repo, agentDir, spec, rules, task, usage, env: rigEnv };
  }
}

function withRig(fn: (rig: Rig) => void): void {
  const rig = makeRig();
  try {
    fn(rig);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
}

/** `withRig` for a body that awaits: the rig is taken away when the body ends. */
async function withRigAsync(fn: (rig: Rig) => Promise<void>): Promise<void> {
  const rig = makeRig();
  try {
    await fn(rig);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
}

/** What the stand-in was asked, as the arguments of its last call. */
function argv(log: string): string[] {
  const file = join(log, "argv");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((line) => line !== "");
}

/** Every call the stand-in was asked for, one line per call, in order. */
function calls(log: string): string[] {
  const file = join(log, "calls");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((line) => line !== "");
}

interface Mount {
  source: string;
  target: string;
  mode: string;
}

/** The mounts of a `docker run`: each `--volume SRC:TGT:MODE`, parsed. */
function mounts(args: readonly string[]): Mount[] {
  const found: Mount[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg !== "--volume" && arg !== "-v") continue;
    const value = args[i + 1] ?? "";
    const parts = value.split(":");
    assert.equal(parts.length, 3, `a mount is SRC:TGT:MODE: ${value}`);
    found.push({ source: parts[0] ?? "", target: parts[1] ?? "", mode: parts[2] ?? "" });
    i += 1;
  }
  return found;
}

function run(rig: Rig, extra: NodeJS.ProcessEnv = {}): { status: number | null; stderr: string } {
  const ran = spawnSync(join(script), [rig.tree, rig.task, join(rig.dir, "run.log")], {
    cwd: rig.dir,
    env: rig.env(extra),
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: ran.status, stderr: ran.stderr };
}

test("the container mounts five things and no others", () => {
  withRig((rig) => {
    const { status, stderr } = run(rig);
    assert.equal(status, 0, stderr);

    // The flags belong to `run`, so they are read between `run` and the image.
    const args = argv(rig.log);
    assert.equal(args[0], "run", `docker is asked to run a container: ${args.join(" ")}`);
    const image = args.indexOf(PINNED_IMAGE);
    assert.ok(image > 0, `the image is named: ${args.join(" ")}`);
    const flags = args.slice(1, image);
    assert.ok(flags.includes("--rm"), "the container is taken away when the agent ends");
    assert.ok(flags.includes("--name"), "the container is named");
    assert.equal(args[args.indexOf("--name") + 1], "loom-j1", "the name carries the job id");

    const want: Mount[] = [
      { source: rig.tree, target: rig.tree, mode: "rw" },
      { source: rig.repo, target: rig.repo, mode: "rw" },
      { source: join(rig.agentDir, "auth.json"), target: join(rig.agentDir, "auth.json"), mode: "ro" },
      { source: join(rig.agentDir, "settings.json"), target: join(rig.agentDir, "settings.json"), mode: "ro" },
      { source: rig.spec, target: rig.spec, mode: "ro" },
      { source: rig.rules, target: rig.rules, mode: "ro" },
    ];
    const found = mounts(args);
    const key = (mount: Mount): string => `${mount.source}:${mount.target}:${mount.mode}`;
    assert.deepEqual(found.map(key).sort(), want.map(key).sort(), `the mounts are these and no others: ${JSON.stringify(found)}`);

    // Nothing outside the list reaches the container: the desk's home, the
    // worker's whole agent directory, and anything under it that is not one of
    // the two files.
    const home = process.env.HOME ?? "";
    for (const mount of found) {
      assert.notEqual(mount.source, rig.agentDir, "the agent directory is not mounted whole");
      assert.notEqual(mount.source, home, "the desk's home is not mounted");
      assert.doesNotMatch(mount.source, /(^|\/)\.pi(\/|$)/, `~/.pi is not mounted: ${mount.source}`);
    }

    // The worktree is mounted at its own path, and the agent works there.
    assert.equal(args[args.indexOf("--workdir") + 1], rig.tree);
  });
});

test("the usage file holds one line per reply", () => {
  withRig((rig) => {
    const replies = join(rig.dir, "replies.jsonl");
    writeFileSync(
      replies,
      [
        '{"type":"usage","model":"anthropic/claude-sonnet-5.5","input":10,"output":2,"cacheRead":0,"cacheWrite":0}',
        '{"type":"text","text":"not a usage line"}',
        '{"type":"usage","model":"anthropic/claude-sonnet-5.5","input":20,"output":3,"cacheRead":1,"cacheWrite":0}',
        "",
      ].join("\n"),
    );

    const { status, stderr } = run(rig, { FAKE_DOCKER_REPLIES: replies });
    assert.equal(status, 0, stderr);

    const lines = readFileSync(rig.usage, "utf8").split("\n").filter((line) => line.trim() !== "");
    assert.deepEqual(
      lines.map((line) => JSON.parse(line) as Record<string, unknown>),
      [
        { model: "claude-sonnet-5.5", input: 10, output: 2, cacheRead: 0, cacheWrite: 0 },
        { model: "claude-sonnet-5.5", input: 20, output: 3, cacheRead: 1, cacheWrite: 0 },
      ],
    );
    assert.match(readFileSync(join(rig.dir, "run.log"), "utf8"), /"type":"usage"/);
  });
});

test("a setting the run needs, unset, is a named refusal and starts no container", () => {
  for (const name of ["LOOM_JOB_ID", "LOOM_REPO", "LOOM_SPEC_DIR", "LOOM_AGENT_RULES"]) {
    withRig((rig) => {
      const { status, stderr } = run(rig, { [name]: "" });
      assert.equal(status, 2, `${name} unset: ${stderr}`);
      assert.match(stderr, new RegExp(`${name} is required`), `${name} is named`);
      assert.equal(argv(rig.log).length, 0, `no container is started with ${name} unset`);
    });
  }
});

/** The `--env NAME=VALUE` pairs of a `docker run`, parsed. */
function environment(args: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg !== "--env" && arg !== "-e") continue;
    const value = args[i + 1] ?? "";
    const name = value.slice(0, value.indexOf("="));
    assert.notEqual(name, "", `an environment entry is NAME=VALUE: ${value}`);
    found.set(name, value.slice(name.length + 1));
    i += 1;
  }
  return found;
}

test("the container's environment is the settings the run needs and no others", () => {
  withRig((rig) => {
    const { status, stderr } = run(rig, { LOOM_OWNER_KEY: "fake-owner-key" });
    assert.equal(status, 0, stderr);

    const args = argv(rig.log);
    const image = args.indexOf(PINNED_IMAGE);
    assert.ok(image > 0, `the pinned image is named: ${args.join(" ")}`);
    // Every variable is a flag of `run`, which is what docker reads them as: an
    // entry after the image is an argument to pi.
    const found = environment(args.slice(1, image));
    assert.deepEqual(
      [...found.keys()].sort(),
      [
        "GIT_AUTHOR_EMAIL",
        "GIT_AUTHOR_NAME",
        "GIT_COMMITTER_EMAIL",
        "GIT_COMMITTER_NAME",
        "LOOM_MODEL",
        "LOOM_THINKING",
        "LOOM_USAGE_FILE",
      ].sort(),
      `the environment is these and no others: ${JSON.stringify([...found])}`,
    );
    assert.equal(found.get("LOOM_MODEL"), "deepseek/deepseek-v4.1-flash-1017");
    assert.equal(found.get("LOOM_THINKING"), "off");
    assert.equal(found.get("GIT_AUTHOR_NAME"), "loom-test");
    assert.equal(found.get("GIT_AUTHOR_EMAIL"), "loom-test@example.com");
    assert.equal(found.get("GIT_COMMITTER_NAME"), "loom-test");
    assert.equal(found.get("GIT_COMMITTER_EMAIL"), "loom-test@example.com");
    assert.equal(found.get("LOOM_USAGE_FILE"), rig.usage);

    // A variable outside the list does not reach the container, however it is
    // spelled: the desk's environment is not handed over whole.
    for (const name of ["LOOM_OWNER_KEY", "HOME", "PATH", "SSH_AUTH_SOCK", "LOOM_AGENT_DIR"]) {
      assert.equal(found.has(name), false, `${name} does not reach the container`);
    }
    // `--env NAME` with no `=VALUE` copies the desk's variable in, so it is not
    // used either.
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] !== "--env" && args[i] !== "-e") continue;
      assert.match(args[i + 1] ?? "", /=/, `every entry names its value: ${args[i + 1] ?? ""}`);
    }
    assert.equal(
      args.some((arg) => arg === "--env-file" || arg === "-"),
      false,
      "no file and no inherited environment is passed",
    );
  });
});

test("an image named by tag is refused and starts no container", () => {
  for (const tag of ["loom-worker", "loom-worker:latest", "loom-worker:1.0.0", `loom-worker@sha256:${"A".repeat(64)}`, "loom-worker@sha256:abc"]) {
    withRig((rig) => {
      const { status, stderr } = run(rig, { LOOM_WORKER_IMAGE: tag });
      assert.equal(status, 2, `${tag}: ${stderr}`);
      assert.match(stderr, /LOOM_WORKER_IMAGE=.*is not pinned by digest/, `${tag} is named`);
      assert.equal(argv(rig.log).length, 0, `no container is started with ${tag}`);
    });
  }
});

test("an unset image is a named refusal and starts no container", () => {
  withRig((rig) => {
    const { status, stderr } = run(rig, { LOOM_WORKER_IMAGE: "" });
    assert.equal(status, 2, stderr);
    assert.match(stderr, /LOOM_WORKER_IMAGE is required/);
    assert.equal(argv(rig.log).length, 0, "no container is started with no image");
  });
});

/** The most a case waits for a file to hold what it is waiting for. */
const POLL_LIMIT_MS = 10_000;

/** Wait, without a fixed sleep, until `seen` has something in it. */
async function until(seen: () => string[], what: string): Promise<string[]> {
  const deadline = Date.now() + POLL_LIMIT_MS;
  for (;;) {
    const found = seen();
    if (found.length > 0) return found;
    if (Date.now() >= deadline) {
      assert.fail(`${what} did not appear within ${POLL_LIMIT_MS} ms`);
    }
    await new Promise((settle) => setTimeout(settle, 10));
  }
}

test("a stop stops the container the run started", async () => {
  await withRigAsync(async (rig) => {
    const ran = spawn(join(script), [rig.tree, rig.task, join(rig.dir, "run.log")], {
      cwd: rig.dir,
      env: rig.env({ FAKE_DOCKER_WAITS: "1" }),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    ran.stderr.setEncoding("utf8");
    ran.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((settle) => {
      ran.on("close", (code, signal) => settle({ code, signal }));
    });

    try {
      // The container is running when the `run` call is recorded, and not
      // before: the stop is sent to a script that has a container to stop.
      const asked = await until(
        () => calls(rig.log).filter((line) => line === "run" || line.startsWith("run ")),
        "the `docker run` call",
      );
      assert.equal(asked.length, 1, `one container is started: ${asked.join(", ")}`);

      ran.kill("SIGTERM");
      const { code, signal } = await closed;
      assert.equal(signal, null, "the script ends by itself, not by the signal");
      assert.equal(code, 143, `a stopped script exits 143: ${stderr}`);

      assert.ok(
        calls(rig.log).includes("stop loom-j1"),
        `the stop names the run's container: ${JSON.stringify(calls(rig.log))}`,
      );
    } finally {
      ran.kill("SIGKILL");
      await closed;
    }
  });
});

test("the script is an executable of its own", () => {
  assert.equal(resolve(script), script);
  const ran = spawnSync("bash", ["-n", script], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(readFileSync(script, "utf8"), /^#!\/usr\/bin\/env bash$/m);
});
