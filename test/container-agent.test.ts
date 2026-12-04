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
import { spawnSync } from "node:child_process";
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

/**
 * A stand-in for `docker` that records its arguments, one per line, and prints
 * what the agent would print. It never starts anything.
 */
const FAKE_DOCKER = `#!/bin/sh
log="\${FAKE_DOCKER_LOG:?}"
: >"$log/argv"
for arg in "$@"; do printf '%s\\n' "$arg" >>"$log/argv"; done
if [ "\${1:-}" = "run" ]; then
  if [ -n "\${FAKE_DOCKER_REPLIES:-}" ]; then cat "$FAKE_DOCKER_REPLIES"; fi
fi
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

function withRig(fn: (rig: Rig) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-container-agent-"));
  try {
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
        LOOM_WORKER_IMAGE: "loom-worker",
        LOOM_AGENT_BIN: "pi",
        LOOM_USAGE_FILE: usage,
        ...extra,
      };
      for (const name of RUN_ENV) {
        if (extra[name] === undefined) continue;
        if (extra[name] === "") delete env[name];
      }
      return env;
    };

    fn({ dir, bin, log, tree, repo, agentDir, spec, rules, task, usage, env: rigEnv });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What the stand-in was asked, as the arguments of its last call. */
function argv(log: string): string[] {
  const file = join(log, "argv");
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
    const image = args.indexOf("loom-worker");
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

test("the script is an executable of its own", () => {
  assert.equal(resolve(script), script);
  const ran = spawnSync("bash", ["-n", script], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(readFileSync(script, "utf8"), /^#!\/usr\/bin\/env bash$/m);
});
