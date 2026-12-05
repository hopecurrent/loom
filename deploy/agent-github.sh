#!/usr/bin/env bash
# An agent script that runs the job on a GitHub runner.
#
# Loom knows nothing about this file. The runner hands it a worktree, a task and
# a log, and names `$LOOM_USAGE_FILE`, where the report of what the run cost
# goes. Everything about the harness lives here: the workflow's inputs, the
# wait for its run, the artifact it brings back, and the branch it fetches.
#
#   LOOM_JOB_ID           the job's id                              (required)
#   LOOM_MODEL            the model for the run                     (required)
#   LOOM_THINKING         the thinking level                        (default off)
#   LOOM_GH_BIN           the GitHub command line program           (default gh)
#   LOOM_GH_WORKFLOW      the workflow's filename                   (default loom-job.yml)
#   LOOM_GH_POLL_SECONDS  the wait between two status requests      (default 20)
#   LOOM_GH_RUN_WAIT_SECONDS the wait for the run to appear         (default 60)
#   LOOM_USAGE_FILE       where the usage lines go                  (default /dev/null)
#
# The workflow is `deploy/github/loom-job.yml`, copied into the target
# repository's `.github/workflows/` and dispatched by hand. It runs one job and
# pushes `job/<job id>`. This script starts it, waits for it, brings back what
# the run cost and what it said, and moves the worktree's branch to the commit
# the run pushed.
#
# Every `gh` command runs inside the worktree, so `gh` uses the worktree's
# repository without being told which one.
set -uo pipefail

tree=${1:-}
task=${2:-}
log=${3:-/dev/null}
if [ -z "$tree" ] || [ -z "$task" ]; then
  echo "usage: agent-github.sh TREE TASK LOG" >&2
  exit 2
fi

job=${LOOM_JOB_ID:-}
if [ -z "$job" ]; then
  echo "agent-github.sh: LOOM_JOB_ID is required: it names the run and its branch" >&2
  exit 2
fi

model=${LOOM_MODEL:-}
if [ -z "$model" ]; then
  echo "agent-github.sh: LOOM_MODEL is required: the model the run uses" >&2
  exit 2
fi

thinking=${LOOM_THINKING:-off}
gh=${LOOM_GH_BIN:-gh}
workflow=${LOOM_GH_WORKFLOW:-loom-job.yml}
poll=${LOOM_GH_POLL_SECONDS:-20}
run_wait=${LOOM_GH_RUN_WAIT_SECONDS:-60}
usage=${LOOM_USAGE_FILE:-/dev/null}

branch="job/$job"
artifact="loom-$job"
run_name="loom $job"

# A relative path means the same thing only if it is made absolute once, before
# the script changes directory into the worktree.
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
usage="$(abspath "$usage")"

say() {
  printf '%s\n' "agent-github.sh: $*"
}

indir() {
  ( cd "$tree" && "$@" )
}

say "job $job on the runner via $workflow" >>"$log"

# The base is the worktree's current commit, and the task is named as the
# workflow's checkout sees it: a path inside the tree, not the one on the desk.
base="$(indir git rev-parse HEAD)" || {
  say "could not read the worktree's commit at $tree" >&2
  exit 1
}
case "$task" in
  "$tree"/*) task_rel=${task#"$tree"/} ;;
  *)
    say "the task $task is not inside the worktree $tree" >&2
    exit 1
    ;;
esac

# The run is cancelled on a stop, and its artifact is brought back either way.
run_id=""
stopping=""
on_stop() {
  if [ -n "$stopping" ]; then
    return
  fi
  stopping=yes
  say "stopped: cancelling run ${run_id:-unknown}"
  if [ -n "$run_id" ]; then
    indir "$gh" run cancel "$run_id" >/dev/null 2>&1 || true
  fi
  collect
  exit 143
}
trap on_stop SIGTERM SIGINT

# Bring back what the run left: its usage lines to the usage file, its log text
# to the log file. An artifact that is missing is a run that reported nothing,
# and that is a line in the log rather than an error.
collect() {
  local dir
  dir="$(mktemp -d "${TMPDIR:-/tmp}/loom-artifact.XXXXXX")" || return 0
  if [ -z "$run_id" ]; then
    say "no run to download the artifact $artifact from" >>"$log"
    rm -rf "$dir"
    return 0
  fi
  if indir "$gh" run download "$run_id" --name "$artifact" --dir "$dir" >/dev/null 2>&1; then
    if [ -f "$dir/usage.jsonl" ]; then
      cat "$dir/usage.jsonl" >>"$usage"
    fi
    if [ -f "$dir/agent.log" ]; then
      cat "$dir/agent.log" >>"$log"
    fi
  else
    say "the run $run_id left no artifact $artifact" >>"$log"
  fi
  rm -rf "$dir"
}

# 1-2. Start the workflow with the five inputs it reads.
indir "$gh" workflow run "$workflow" \
  -f "job=$job" \
  -f "base=$base" \
  -f "task=$task_rel" \
  -f "model=$model" \
  -f "thinking=$thinking" >>"$log" 2>&1 || {
  say "could not start $workflow" >&2
  exit 1
}

# 3. Find the run by its name: the dispatch's answer does not carry the id.
waited=0
while [ -z "$run_id" ]; do
  run_id="$(indir "$gh" run list --workflow "$workflow" --limit 50 \
    --json databaseId,name --jq ".[] | select(.name == \"$run_name\") | .databaseId" 2>/dev/null \
    | head -n 1)"
  if [ -n "$run_id" ]; then
    break
  fi
  if [ "$waited" -ge "$run_wait" ]; then
    say "no run named '$run_name' for job $job after $run_wait seconds" >&2
    exit 1
  fi
  sleep 5
  waited=$((waited + 5))
done
say "run $run_id is $run_name" >>"$log"

# 4. Wait for the run to end.
status=""
while :; do
  status="$(indir "$gh" run view "$run_id" --json status --jq .status 2>/dev/null)"
  if [ "$status" = "completed" ]; then
    break
  fi
  sleep "$poll"
done

conclusion="$(indir "$gh" run view "$run_id" --json conclusion --jq .conclusion 2>/dev/null)"
url="$(indir "$gh" run view "$run_id" --json url --jq .url 2>/dev/null)"

# 5. What the run cost and what it said.
collect

# 6-7. A successful run moved the job's branch, and the worktree follows it.
if [ "$conclusion" != "success" ]; then
  say "run $run_id ended $conclusion: $url" >&2
  exit 1
fi
indir git fetch origin "$branch" >>"$log" 2>&1 || {
  say "could not fetch $branch from origin" >&2
  exit 1
}
indir git merge --ff-only FETCH_HEAD >>"$log" 2>&1 || {
  say "the worktree's branch cannot fast-forward to $branch" >&2
  exit 1
}
say "run $run_id succeeded; $branch is merged into the worktree" >>"$log"
exit 0
