#!/usr/bin/env bash
# A reference agent script. Loom knows nothing about this file: the adapter
# hands it a worktree, a task and a log, and names `$LOOM_USAGE_FILE`, where the
# report of what the run cost goes. Everything about the harness lives here.
#
#   LOOM_AGENT_BIN   what to run as the agent  (required)
#   LOOM_USAGE_FILE  where the usage lines go  (set by the runner)
#
# The agent is handed one prompt on stdin: a sentence that says to stay on this
# worktree's branch, and then the brief's text. Its stdout is read one line at a
# time. Each reply is one JSON line, `{"type":"usage","model","input","output",
# "cacheRead","cacheWrite"}`, and each is appended to the usage file the moment
# it arrives, before the next line is read. A reply already on disk is a reply
# already counted: a run that is stopped mid-way keeps what it has spent, and a
# stopped agent never reaches an after-the-fact step.
set -uo pipefail

tree=${1:-}
task=${2:-}
log=${3:-/dev/null}
if [ -z "$tree" ] || [ -z "$task" ]; then
  echo "usage: agent.sh TREE TASK LOG" >&2
  exit 2
fi

agent=${LOOM_AGENT_BIN:-}
if [ -z "$agent" ]; then
  echo "agent.sh: LOOM_AGENT_BIN is required: this script runs the agent it names" >&2
  exit 2
fi

usage=${LOOM_USAGE_FILE:-/dev/null}

# The sentence stands before the brief's text. A worker told only to commit on
# the current branch has still made one of its own; this one says not to.
prompt="Do not make a branch, and do not switch to another one: commit on the
branch this worktree is on.

Brief:
"

# The interpreter is started with the agent's stdout on a pipe, and the reading
# happens in this process. A stop reaches it like any other process, and every
# line read before then is already on disk. A stop is passed on to the agent, so
# a stopped script does not leave an agent behind holding the pipe.
exec node - "$agent" "$task" "$log" "$usage" "$prompt" <<'JS'
import { appendFileSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";

const [agent, task, log, usage, prompt] = process.argv.slice(2);

// What the agent reads on stdin: the script's sentence, then the brief. The
// brief is a file in the worktree, so it is read here rather than passed as an
// argument the agent could mistake for one of its own.
const input = prompt + readFileSync(task, "utf8");

const reply = (line) => {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  if (event?.type !== "usage") return;
  const string = typeof event.model === "string" && event.model.trim() !== "";
  const whole = ["input", "output", "cacheRead", "cacheWrite"].every(
    (name) => Number.isSafeInteger(event[name]) && event[name] >= 0,
  );
  if (!whole) return;
  // The resolved model, without the provider prefix the rates table does not
  // use: `anthropic/claude-sonnet-5.5` is priced as `claude-sonnet-5.5`.
  const model = string ? event.model.trim().replace(/^[^/]+\//, "") : null;
  appendFileSync(usage, `${JSON.stringify({
    model: model === null || model === "" ? null : model,
    input: event.input,
    output: event.output,
    cacheRead: event.cacheRead,
    cacheWrite: event.cacheWrite,
  })}\n`);
  // The same line, in the run's log: the usage file is the adapter's and the
  // log is the reader's, and neither is the other's.
  appendFileSync(log, `${line}\n`);
};

const child = spawn(agent, [], { stdio: ["pipe", "pipe", "inherit"] });
// The agent reads its prompt on stdin, and a stop on the pipe is not the
// script's to report: `EPIPE` here says the agent has already gone.
child.stdin.on("error", () => {});
child.stdin.end(input);
let pending = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  pending += chunk;
  let index;
  while ((index = pending.indexOf("\n")) !== -1) {
    reply(pending.slice(0, index));
    pending = pending.slice(index + 1);
  }
});
child.stdout.on("end", () => {
  if (pending.trim() !== "") reply(pending);
  pending = "";
});

// The runner stops the process group: this process hears the SIGTERM and hands
// it to the agent, which is the one that has cleanup of its own to do.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

const status = await new Promise((settle) => {
  child.on("close", (code, signal) => {
    settle(code ?? (signal === "SIGTERM" ? 143 : 1));
  });
});
process.exit(status);
JS
