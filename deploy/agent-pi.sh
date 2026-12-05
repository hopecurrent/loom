#!/usr/bin/env bash
# An agent script that starts the pi agent on the machine it runs on.
#
# Loom knows nothing about this file. The runner hands it a worktree, a task and
# a log, and names `$LOOM_USAGE_FILE`, where the report of what the run cost
# goes. Everything about pi lives here: its options, and the shape of the lines
# it prints.
#
#   LOOM_MODEL        the model for the run                     (required)
#   LOOM_AGENT_DIR    the directory holding auth.json and
#                     settings.json                            (required)
#   LOOM_AGENT_RULES  the rules file given to the agent        (required)
#   LOOM_THINKING     the thinking level                       (default off)
#   LOOM_PI_BIN       the pi program                           (default pi)
#   LOOM_USAGE_FILE   where the usage lines go                 (default /dev/null)
#
# The machine that runs this script provides the isolation: this file starts a
# program and reads what it prints, and it names no path outside its arguments
# and its settings. The one file it reads and never prints is `auth.json`: a
# credential in a log is a credential in the repository's history.
#
# The agent's output is read one line at a time. Each line is one JSON object,
# and an assistant reply is appended to the log, and its usage to the usage
# file, the moment it arrives, before the next line is read. A reply already on
# disk is a reply already counted: a run that is stopped mid-way keeps what it
# has spent.
set -uo pipefail

tree=${1:-}
task=${2:-}
log=${3:-/dev/null}
if [ -z "$tree" ] || [ -z "$task" ]; then
  echo "usage: agent-pi.sh TREE TASK LOG" >&2
  exit 2
fi

model=${LOOM_MODEL:-}
if [ -z "$model" ]; then
  echo "agent-pi.sh: LOOM_MODEL is required: it names the model the run uses" >&2
  exit 2
fi

thinking=${LOOM_THINKING:-off}

agent_dir=${LOOM_AGENT_DIR:-}
if [ -z "$agent_dir" ]; then
  echo "agent-pi.sh: LOOM_AGENT_DIR is required: it holds the run's auth.json and settings.json" >&2
  exit 2
fi
# Readable, and nothing of it on the way out: the check is a test of the file,
# never a read of its content.
if [ ! -r "$agent_dir/auth.json" ]; then
  echo "agent-pi.sh: $agent_dir/auth.json is missing or unreadable: the run reads the worker's own credential" >&2
  exit 2
fi

rules=${LOOM_AGENT_RULES:-}
if [ -z "$rules" ]; then
  echo "agent-pi.sh: LOOM_AGENT_RULES is required: it is the rules file the run reads" >&2
  exit 2
fi
if [ ! -f "$rules" ]; then
  echo "agent-pi.sh: LOOM_AGENT_RULES=${rules} is not a file" >&2
  exit 2
fi

pi=${LOOM_PI_BIN:-pi}
usage=${LOOM_USAGE_FILE:-/dev/null}

# The prompt is four sentences, a blank line, then the brief's text. A worker
# told only to commit on the current branch has still made one of its own; the
# third sentence says not to.
prompt="You are one worker in a worktree of this repository.
Implement the brief below. Commit your work on the current branch in one commit, and do not push or merge.
Do not make a branch, and do not switch to another one.
The bar is ./checks; run it and iterate until it passes.

$(cat "$task")"

# The worktree's own hooks are the run's: a commit made there is checked the way
# the repository checks every commit.
cd "$tree" || {
  echo "agent-pi.sh: could not change to $tree" >&2
  exit 2
}
git config core.hooksPath .githooks

# The interpreter is started with the agent's stdout on a pipe, and the reading
# happens in this process. A stop reaches it like any other process, and every
# line read before then is already on disk. A stop is passed on to the agent, so
# a stopped script does not leave an agent behind holding the pipe.
exec node - "$pi" "$model" "$thinking" "$agent_dir" "$rules" "$log" "$usage" "$prompt" <<'JS'
import { appendFileSync, openSync } from "node:fs";
import { spawn } from "node:child_process";

const [pi, model, thinking, agentDir, rules, log, usage, prompt] = process.argv.slice(2);

// The agent's own error output is the log's: a run that fails says why there.
const logFd = openSync(log, "a");

// The provider name is not part of the model the rates table prices:
// `deepseek/deepseek-v4.1-flash-1017` is priced as `deepseek-v4.1-flash-1017`.
const bare = (name) => name.replace(/^[^/]+\//, "");

// One assistant reply: its text goes to the log, its usage to the usage file.
// Both are on disk before the next line is read.
const reply = (event) => {
  const message = event.message ?? {};
  const content = Array.isArray(message.content) ? message.content : [];
  for (const block of content) {
    if (block?.type === "text" && typeof block.text === "string") {
      appendFileSync(log, `${block.text}\n`);
    }
  }
  if (message.usage === undefined || message.usage === null) return;
  const count = (name) => (Number.isSafeInteger(message.usage[name]) ? message.usage[name] : 0);
  const named = message.responseModel ?? message.model;
  appendFileSync(usage, `${JSON.stringify({
    model: typeof named === "string" && named.trim() !== "" ? bare(named.trim()) : null,
    input: count("input"),
    output: count("output"),
    cacheRead: count("cacheRead"),
    cacheWrite: count("cacheWrite"),
  })}\n`);
};

const line = (text) => {
  let event;
  try {
    event = JSON.parse(text);
  } catch {
    return;
  }
  if (event?.type !== "message_end") return;
  if (event.message?.role !== "assistant") return;
  reply(event);
};

const child = spawn(
  pi,
  ["-p", "--mode", "json", "--model", model, "--thinking", thinking,
    "--agent-dir", agentDir, "--append-system-prompt", rules, "--", prompt],
  { stdio: ["ignore", "pipe", logFd] },
);
child.on("error", (error) => {
  process.stderr.write(`agent-pi.sh: could not start ${pi}: ${String(error)}\n`);
  process.exit(1);
});

let pending = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  pending += chunk;
  let index;
  while ((index = pending.indexOf("\n")) !== -1) {
    line(pending.slice(0, index));
    pending = pending.slice(index + 1);
  }
});
child.stdout.on("end", () => {
  if (pending.trim() !== "") line(pending);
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
