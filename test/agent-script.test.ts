// SPDX-License-Identifier: LicenseRef-Proprietary
// The reference agent script: what it tells the worker, and what it reports.
//
// It hands the agent one prompt on stdin, and that prompt says to stay on the
// worktree's branch before it says anything the brief says. A worker that read
// only "commit on the current branch" made a branch of its own on 4 Dec, so the
// sentence is forbidding rather than reminding.
//
// The defect this covers: the deployment's agent used to write its usage lines
// once, after the agent had ended by itself, so a run that was stopped said it
// cost nothing. `deploy/agent.sh` appends one line per reply before it reads the
// next, so a stopped run keeps what it spent. The runner is not under test here:
// it already reads the file when a run ends for any cause.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, "deploy/agent.sh");

/** The usage file's lines, trimmed and without the empty last one. */
function usageLines(path: string): string[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

/**
 * Poll until `want` lines are on disk, or the limit passes. No fixed sleep: the
 * test waits on the file, which is what a stopped run's ledger depends on.
 */
async function waitForLines(path: string, want: number, limitMs: number): Promise<string[]> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const lines = usageLines(path);
    if (lines.length >= want) return lines;
    if (Date.now() >= deadline) {
      throw new Error(`the usage file holds ${lines.length} lines after ${limitMs} ms, not ${want}: ${JSON.stringify(lines)}`);
    }
    await new Promise<void>((settle) => {
      setTimeout(settle, 10);
    });
  }
}

test("a reply is on disk before the agent's next one, and a stopped script keeps both", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-agent-script-"));
  const usage = join(dir, "usage.jsonl");
  const log = join(dir, "run.log");
  writeFileSync(usage, "");
  mkdirSync(join(dir, "tree"), { recursive: true });
  writeFileSync(join(dir, "TASK.md"), "do the work\n");

  // A fake agent: two replies, then it waits, so it is still running when the
  // test stops the script. It must never reach its own end: an agent that ends
  // by itself is not the case this test is about.
  const fake = join(dir, "fake-agent.sh");
  writeFileSync(
    fake,
    [
      "#!/bin/sh",
      'printf \'%s\\n\' \'{"type":"usage","model":"anthropic/claude-sonnet-5.5","input":10,"output":2,"cacheRead":0,"cacheWrite":0}\'',
      'printf \'%s\\n\' \'{"type":"usage","model":"anthropic/claude-sonnet-5.5","input":20,"output":3,"cacheRead":1,"cacheWrite":0}\'',
      "exec sleep 300",
      "",
    ].join("\n"),
    { encoding: "utf8" },
  );
  chmodSync(fake, 0o755);

  const child = spawn(join(script), [join(dir, "tree"), join(dir, "TASK.md"), log], {
    cwd: dir,
    env: { ...process.env, LOOM_AGENT_BIN: fake, LOOM_USAGE_FILE: usage },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let noise = "";
  child.stdout.on("data", (chunk: Buffer) => {
    noise += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    noise += chunk.toString("utf8");
  });

  try {
    // Both replies are on disk while the agent is still running: the wait after
    // them has not ended, so nothing wrote them at the end of the run.
    const lines = await waitForLines(usage, 2, 10_000);
    assert.equal(child.exitCode, null, `the script ended before it could be stopped: ${noise}`);

    const entries = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(entries, [
      { model: "claude-sonnet-5.5", input: 10, output: 2, cacheRead: 0, cacheWrite: 0 },
      { model: "claude-sonnet-5.5", input: 20, output: 3, cacheRead: 1, cacheWrite: 0 },
    ]);
  } finally {
    // The script owns a whole process group in a real run; here it is one
    // process, and its fake agent is a child. Both go.
    if (child.pid !== undefined && child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
    await new Promise<void>((settle) => {
      if (child.exitCode !== null) {
        settle();
        return;
      }
      child.once("exit", () => {
        settle();
      });
    });
  }

  // What was written before the stop is still there: the ledger reads the whole
  // file, and a stopped run is not a run that cost nothing.
  assert.equal(usageLines(usage).length, 2);
  assert.match(readFileSync(log, "utf8"), /"type":"usage"/);
  rmSync(dir, { recursive: true, force: true });
});

test("no agent named is a named refusal, not a run that costs nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-agent-script-"));
  const ran = spawn(join(script), [dir, join(dir, "TASK.md"), join(dir, "run.log")], {
    cwd: dir,
    env: { ...process.env, LOOM_AGENT_BIN: "", LOOM_USAGE_FILE: join(dir, "usage.jsonl") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let err = "";
  ran.stderr.on("data", (chunk: Buffer) => {
    err += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((settle) => {
    ran.once("exit", (status) => {
      settle(status);
    });
  });
  assert.equal(code, 2);
  assert.match(err, /LOOM_AGENT_BIN is required/);
  rmSync(dir, { recursive: true, force: true });
});

test("the prompt forbids a branch, and says so before the brief", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-agent-script-"));
  const log = join(dir, "run.log");
  const promptFile = join(dir, "prompt.txt");
  const usage = join(dir, "usage.jsonl");
  writeFileSync(usage, "");
  mkdirSync(join(dir, "tree"), { recursive: true });
  writeFileSync(join(dir, "TASK.md"), "MARKER OF THE BRIEF\n");

  // A fake agent: it prints what it was handed on stdin and exits, so the test
  // reads the prompt from the file a stopped run would never leave behind.
  const fake = join(dir, "fake-agent.sh");
  writeFileSync(
    fake,
    ["#!/bin/sh", `cat > ${JSON.stringify(promptFile)}`, ""].join("\n"),
    { encoding: "utf8" },
  );
  chmodSync(fake, 0o755);

  const ran = spawn(join(script), [join(dir, "tree"), join(dir, "TASK.md"), log], {
    cwd: dir,
    env: { ...process.env, LOOM_AGENT_BIN: fake, LOOM_USAGE_FILE: usage },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let noise = "";
  ran.stdout.on("data", (chunk: Buffer) => {
    noise += chunk.toString("utf8");
  });
  ran.stderr.on("data", (chunk: Buffer) => {
    noise += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((settle) => {
    ran.once("exit", (status) => {
      settle(status);
    });
  });
  assert.equal(code, 0, `the script ended ${String(code)}: ${noise}`);

  const prompt = readFileSync(promptFile, "utf8");
  const sentence = prompt.indexOf("Do not make a branch, and do not switch to another one");
  assert.notEqual(sentence, -1, `the prompt does not forbid a branch: ${JSON.stringify(prompt)}`);
  // Before the brief's text: the first thing read is the rule about the branch.
  const brief = prompt.indexOf("MARKER OF THE BRIEF");
  assert.notEqual(brief, -1, `the prompt does not carry the brief: ${JSON.stringify(prompt)}`);
  assert.ok(sentence < brief, `the brief comes first: ${JSON.stringify(prompt)}`);
  rmSync(dir, { recursive: true, force: true });
});
