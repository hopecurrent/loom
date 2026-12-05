// SPDX-License-Identifier: LicenseRef-Proprietary
// The agent script that starts pi: what it tells the agent, and what it reports.
//
// The defect this covers: the repository held no script that starts the pi
// agent. The one that did the work was an untracked file on one laptop, named
// that laptop's paths, and depended on the macOS sandbox command, so no other
// machine could run a job. `deploy/agent-pi.sh` names no path outside its
// arguments and its settings, reads pi's JSON output one line at a time, and
// never prints a credential.
//
// The pi program is a stand-in that records its arguments and prints prepared
// lines, so this test runs anywhere and starts no agent.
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, "deploy/agent-pi.sh");

/** The four sentences the script puts before the brief's text. */
const PROMPT = [
  "You are one worker in a worktree of this repository.",
  "Implement the brief below. Commit your work on the current branch in one commit, and do not push or merge.",
  "Do not make a branch, and do not switch to another one.",
  "The bar is ./checks; run it and iterate until it passes.",
].join("\n");

/**
 * A stand-in for pi. It records its arguments, one per line, in
 * `$FAKE_PI_LOG/argv`, prints the lines in `$FAKE_PI_REPLIES` when one is named,
 * and exits with `$FAKE_PI_STATUS`. With `$FAKE_PI_WAITS=1` it keeps running
 * until it is stopped, the way an agent mid-run does.
 */
const FAKE_PI = `#!/bin/sh
log="\${FAKE_PI_LOG:?}"
: >"$log/argv"
for arg in "$@"; do printf '%s\\n' "$arg" >>"$log/argv"; done
if [ -n "\${FAKE_PI_REPLIES:-}" ]; then cat "$FAKE_PI_REPLIES"; fi
if [ "\${FAKE_PI_WAITS:-}" = "1" ]; then
  trap 'exit 143' TERM INT
  while :; do sleep 0.05; done
fi
exit "\${FAKE_PI_STATUS:-0}"
`;

/** The variable the environment names, which a test clears to test a refusal. */
const RUN_ENV = ["LOOM_MODEL", "LOOM_AGENT_DIR", "LOOM_AGENT_RULES"];

interface Rig {
  dir: string;
  tree: string;
  task: string;
  log: string;
  agentDir: string;
  rules: string;
  usage: string;
  argv: () => string[];
  env: (extra?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

function makeRig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "loom-agent-pi-"));
  const bin = join(dir, "bin");
  const record = join(dir, "record");
  mkdirSync(bin);
  mkdirSync(record);
  writeFileSync(join(bin, "pi"), FAKE_PI);
  chmodSync(join(bin, "pi"), 0o755);

  const tree = join(dir, "work", "j1");
  const agentDir = join(dir, "agent");
  const rules = join(dir, "AGENT-RULES.md");
  const task = join(tree, "TASK.md");
  const usage = join(dir, "usage.jsonl");
  const log = join(dir, "run.log");
  mkdirSync(join(tree, ".githooks"), { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "auth.json"), '{"key":"sk-or-v1-THIS-IS-THE-CREDENTIAL"}\n');
  writeFileSync(join(agentDir, "settings.json"), "{}\n");
  writeFileSync(rules, "the rules\n");
  writeFileSync(task, "MARKER OF THE BRIEF\n");
  writeFileSync(usage, "");

  const env = (extra: NodeJS.ProcessEnv = {}) => {
    const found: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_PI_LOG: record,
      LOOM_MODEL: "deepseek/deepseek-v4.1-flash-1017",
      LOOM_THINKING: "off",
      LOOM_AGENT_DIR: agentDir,
      LOOM_AGENT_RULES: rules,
      LOOM_PI_BIN: "pi",
      LOOM_USAGE_FILE: usage,
      ...extra,
    };
    for (const name of RUN_ENV) {
      if (extra[name] === "") delete found[name];
    }
    return found;
  };

  return {
    dir,
    tree,
    task,
    log,
    agentDir,
    rules,
    usage,
    env,
    argv: () => {
      const file = join(record, "argv");
      if (!existsSync(file)) return [];
      return readFileSync(file, "utf8").split("\n").filter((line) => line !== "");
    },
  };
}

async function withRig(fn: (rig: Rig) => Promise<void> | void): Promise<void> {
  const rig = makeRig();
  try {
    await fn(rig);
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
}

/** The script, run to its end, with the rig's settings. */
function run(rig: Rig, extra: NodeJS.ProcessEnv = {}): { status: number | null; output: string } {
  const ran = spawnSync(join(script), [rig.tree, rig.task, rig.log], {
    cwd: rig.dir,
    env: rig.env(extra),
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: ran.status, output: `${ran.stdout ?? ""}${ran.stderr ?? ""}` };
}

function usageLines(path: string): Record<string, unknown>[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Two assistant replies, each with usage and text, and a line that is not one. */
const REPLIES = [
  '{"type":"session","id":"s1"}',
  '{"type":"message_end","message":{"role":"user","content":[{"type":"text","text":"the brief"}]}}',
  '{"type":"message_end","message":{"role":"assistant","responseModel":"openrouter/deepseek-v4.1-flash-1017","content":[{"type":"text","text":"FIRST REPLY"}],"usage":{"input":10,"output":2,"cacheRead":3,"cacheWrite":4}}}',
  "not json at all",
  '{"type":"message_end","message":{"role":"assistant","model":"deepseek/deepseek-v4.1-flash-1017","content":[{"type":"text","text":"SECOND REPLY"}],"usage":{"input":20,"output":5}}}',
  "",
].join("\n");

test("each assistant reply's usage is one line, and the model carries no provider name", async () => {
  await withRig((rig) => {
    const replies = join(rig.dir, "replies.jsonl");
    writeFileSync(replies, REPLIES);
    const { status, output } = run(rig, { FAKE_PI_REPLIES: replies });
    assert.equal(status, 0, output);
    assert.deepEqual(usageLines(rig.usage), [
      { model: "deepseek-v4.1-flash-1017", input: 10, output: 2, cacheRead: 3, cacheWrite: 4 },
      { model: "deepseek-v4.1-flash-1017", input: 20, output: 5, cacheRead: 0, cacheWrite: 0 },
    ]);
  });
});

test("the text of each reply is in the log file", async () => {
  await withRig((rig) => {
    const replies = join(rig.dir, "replies.jsonl");
    writeFileSync(replies, REPLIES);
    const { status, output } = run(rig, { FAKE_PI_REPLIES: replies });
    assert.equal(status, 0, output);
    const log = readFileSync(rig.log, "utf8");
    assert.match(log, /FIRST REPLY/);
    assert.match(log, /SECOND REPLY/);
    assert.doesNotMatch(log, /the brief/, "only assistant text is written to the log");
  });
});

test("pi is asked for the run's model, its rules and the prompt", async () => {
  await withRig((rig) => {
    const { status, output } = run(rig, { LOOM_THINKING: "high" });
    assert.equal(status, 0, output);
    const args = rig.argv();
    const at = (flag: string): string => {
      const index = args.indexOf(flag);
      assert.notEqual(index, -1, `${flag} is passed: ${args.join(" ")}`);
      return args[index + 1] ?? "";
    };
    assert.deepEqual(args.slice(0, 2), ["-p", "--mode"], `pi is asked in print mode: ${args.join(" ")}`);
    assert.equal(at("--mode"), "json");
    assert.equal(at("--model"), "deepseek/deepseek-v4.1-flash-1017");
    assert.equal(at("--thinking"), "high");
    assert.equal(at("--agent-dir"), rig.agentDir);
    assert.equal(at("--append-system-prompt"), rig.rules);

    // The prompt is the last argument, and it holds newlines: the stand-in
    // records one argument per line, so it is everything after the `--`.
    const prompt = args.slice(args.indexOf("--") + 1).join("\n");
    assert.ok(prompt.startsWith(PROMPT), `the prompt opens with the four sentences: ${JSON.stringify(prompt.slice(0, 120))}`);
    assert.ok(prompt.trimEnd().endsWith("MARKER OF THE BRIEF"), `the prompt ends with the task's text: ${JSON.stringify(prompt.slice(-60))}`);
    // The flags come before the prompt, so no word of the prompt is read as one.
    assert.deepEqual(args.slice(0, args.indexOf("--")), [
      "-p", "--mode", "json", "--model", "deepseek/deepseek-v4.1-flash-1017",
      "--thinking", "high", "--agent-dir", rig.agentDir,
      "--append-system-prompt", rig.rules,
    ]);
  });
});

test("a setting the run needs, unset, is a named refusal that starts no agent", async () => {
  for (const name of RUN_ENV) {
    await withRig((rig) => {
      const { status, output } = run(rig, { [name]: "" });
      assert.equal(status, 2, `${name} unset: ${output}`);
      assert.match(output, new RegExp(`${name} is required`), `${name} is named`);
      assert.equal(rig.argv().length, 0, `no agent is started with ${name} unset`);
    });
  }
});

test("the script exits with the agent's status", async () => {
  await withRig((rig) => {
    const { status, output } = run(rig, { FAKE_PI_STATUS: "3" });
    assert.equal(status, 3, output);
  });
});

test("a stop ends the agent, and what was reported before it is kept", async () => {
  await withRig(async (rig) => {
    const replies = join(rig.dir, "replies.jsonl");
    // One reply, then the agent keeps running, as an agent mid-run does.
    writeFileSync(
      replies,
      `${REPLIES.split("\n").slice(0, 3).join("\n")}\n`,
    );
    const ran = spawn(join(script), [rig.tree, rig.task, rig.log], {
      cwd: rig.dir,
      env: rig.env({ FAKE_PI_REPLIES: replies, FAKE_PI_WAITS: "1" }),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let output = "";
    ran.stderr.setEncoding("utf8");
    ran.stderr.on("data", (chunk: string) => {
      output += chunk;
    });

    const deadline = Date.now() + 10_000;
    while (usageLines(rig.usage).length === 0) {
      assert.ok(Date.now() < deadline, `no usage line appeared: ${output}`);
      assert.equal(ran.exitCode, null, `the script ended before it was stopped: ${output}`);
      await new Promise((settle) => setTimeout(settle, 10));
    }

    ran.kill("SIGTERM");
    const code = await new Promise<number | null>((settle) => {
      ran.once("exit", (status) => {
        settle(status);
      });
    });
    assert.equal(code, 143, `a stopped run is reported as one: ${output}`);
    assert.deepEqual(usageLines(rig.usage), [
      { model: "deepseek-v4.1-flash-1017", input: 10, output: 2, cacheRead: 3, cacheWrite: 4 },
    ]);
  });
});

test("the credential is in neither the log nor the script's output", async () => {
  await withRig((rig) => {
    const replies = join(rig.dir, "replies.jsonl");
    writeFileSync(replies, REPLIES);
    const { status, output } = run(rig, { FAKE_PI_REPLIES: replies });
    assert.equal(status, 0, output);
    const credential = "sk-or-v1-THIS-IS-THE-CREDENTIAL";
    assert.doesNotMatch(output, new RegExp(credential));
    assert.doesNotMatch(readFileSync(rig.log, "utf8"), new RegExp(credential));
  });
});
