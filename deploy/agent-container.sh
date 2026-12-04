#!/usr/bin/env bash
# An agent script that runs the agent in a container.
#
# Loom knows nothing about this file. The runner hands it a worktree, a task and
# a log, and names `$LOOM_USAGE_FILE`, where the report of what the run cost
# goes. Everything about the harness lives here, and so does everything the
# container may see: the container holds only what the run needs, and this
# script is the one place that says what that is.
#
#   LOOM_JOB_ID         the job, named in the container's name  (required)
#   LOOM_REPO           the bare clone the worktree belongs to   (required)
#   LOOM_SPEC_DIR       the spec checkout, mounted read-only     (required)
#   LOOM_AGENT_RULES    AGENT-RULES.md, mounted read-only        (required)
#   LOOM_AGENT_DIR      the worker's auth.json and settings.json (default var/agent)
#   LOOM_WORKER_IMAGE   the image to run                        (default loom-worker)
#   LOOM_AGENT_BIN      the agent, inside the image             (default pi)
#   LOOM_USAGE_FILE     where the usage lines go                (set by the runner)
#
# The mounts are these five and no others: the worktree read-write at its own
# path, the bare clone read-write, the two files of the worker's agent
# directory read-only, the spec read-only, and AGENT-RULES.md read-only. The
# desk's home, `~/.pi`, and every other repository reach it nowhere.
#
# The agent's output is read one line at a time. Each reply is one JSON line,
# `{"type":"usage","model","input","output","cacheRead","cacheWrite"}`, and each
# is appended to the usage file the moment it arrives, before the next line is
# read. A reply already on disk is a reply already counted: a run that is
# stopped mid-way keeps what it has spent.
set -uo pipefail

tree=${1:-}
task=${2:-}
log=${3:-/dev/null}
if [ -z "$tree" ] || [ -z "$task" ]; then
  echo "usage: agent-container.sh TREE TASK LOG" >&2
  exit 2
fi

job=${LOOM_JOB_ID:-}
if [ -z "$job" ]; then
  echo "agent-container.sh: LOOM_JOB_ID is required: it names the container" >&2
  exit 2
fi

repo=${LOOM_REPO:-}
if [ -z "$repo" ]; then
  echo "agent-container.sh: LOOM_REPO is required: the worktree's commits land in its bare clone" >&2
  exit 2
fi
if [ ! -d "$repo" ]; then
  echo "agent-container.sh: LOOM_REPO=${repo} is not a directory" >&2
  exit 2
fi

spec=${LOOM_SPEC_DIR:-}
if [ -z "$spec" ]; then
  echo "agent-container.sh: LOOM_SPEC_DIR is required: the spec checkout the run reads" >&2
  exit 2
fi
if [ ! -d "$spec" ]; then
  echo "agent-container.sh: LOOM_SPEC_DIR=${spec} is not a directory" >&2
  exit 2
fi

rules=${LOOM_AGENT_RULES:-}
if [ -z "$rules" ]; then
  echo "agent-container.sh: LOOM_AGENT_RULES is required: the rules file the run reads" >&2
  exit 2
fi
if [ ! -f "$rules" ]; then
  echo "agent-container.sh: LOOM_AGENT_RULES=${rules} is not a file" >&2
  exit 2
fi

agent_dir=${LOOM_AGENT_DIR:-var/agent}
for file in auth.json settings.json; do
  if [ ! -f "$agent_dir/$file" ]; then
    echo "agent-container.sh: $agent_dir/$file is missing: the run reads the worker's own $file" >&2
    exit 2
  fi
done

image=${LOOM_WORKER_IMAGE:-loom-worker}
agent=${LOOM_AGENT_BIN:-pi}
usage=${LOOM_USAGE_FILE:-/dev/null}
name="loom-$job"

# A relative path means the same thing inside the container as here only if it
# is made absolute once, before the mount is built.
here="$(pwd -P)"
abspath() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$here" "$1" ;;
  esac
}
tree="$(abspath "$tree")"
task="$(abspath "$task")"
log="$(abspath "$log")"
repo="$(abspath "$repo")"
spec="$(abspath "$spec")"
rules="$(abspath "$rules")"
agent_dir="$(abspath "$agent_dir")"

# The agent runs in the worktree, and is handed the task and the usage file by
# the same names the runner used outside. The container's working directory is
# the worktree, mounted at its own path.
mounts=(
  --volume "$tree:$tree:rw"
  --volume "$repo:$repo:rw"
  --volume "$agent_dir/auth.json:$agent_dir/auth.json:ro"
  --volume "$agent_dir/settings.json:$agent_dir/settings.json:ro"
  --volume "$spec:$spec:ro"
  --volume "$rules:$rules:ro"
)

# The interpreter is started with the container's stdout on a pipe, and the
# reading happens in this process. A stop reaches it like any other process, and
# every line read before then is already on disk.
exec node - "$name" "$image" "$agent" "$tree" "$task" "$log" "$usage" "${mounts[@]}" <<'JS'
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

const [name, image, agent, tree, task, log, usage, ...mounts] = process.argv.slice(2);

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
    (entry) => Number.isSafeInteger(event[entry]) && event[entry] >= 0,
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

// `--rm` takes the container away when the agent ends, whatever the status.
const child = spawn(
  "docker",
  [
    "run", "--rm", "--name", name,
    "--workdir", tree,
    ...mounts,
    image,
    agent, task,
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
);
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

child.on("error", (error) => {
  process.stderr.write(`agent-container.sh: could not start docker: ${String(error)}\n`);
  process.exit(1);
});

const status = await new Promise((settle) => {
  child.on("close", (code, signal) => {
    settle(code ?? (signal === "SIGTERM" ? 143 : 1));
  });
});
process.exit(status);
JS
