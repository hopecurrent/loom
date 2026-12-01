#!/usr/bin/env bash
# One worker. Claim a job, prepare a checkout, run one agent command, report.
#
# Loom never learns what the agent is. This script runs one command in one
# worktree and reports the exit code, and that is the whole contract.
#
#   LOOM_URL    where the broker is        (default http://127.0.0.1:8787)
#   WORKER_ID   this worker's name         (default the hostname)
#   AGENT_CMD   what to run                (default /opt/loom/agent.sh)
#   REPOS WORK LOGS TTL_MS  where things live and how long a lease lasts
#
# AGENT_CMD receives three arguments: the worktree, the task, and the log path.
# It is responsible for its own tools and permissions; this script is not.
set -euo pipefail

LOOM="${LOOM_URL:-http://127.0.0.1:8787}"
WORKER="${WORKER_ID:-$(hostname)}"
REPOS="${REPOS:-/srv/repos}"
WORK="${WORK:-/srv/work}"
LOGS="${LOGS:-/srv/log}"
TTL_MS="${TTL_MS:-120000}"
AGENT_CMD="${AGENT_CMD:-/opt/loom/agent.sh}"

mkdir -p "$WORK" "$LOGS"

post() { curl -fsS -X POST "$LOOM$1" -H 'content-type: application/json' -d "$2"; }

# --- claim ------------------------------------------------------------------
claim=$(post /claim "{\"worker\":\"$WORKER\",\"ttl_ms\":$TTL_MS}") || exit 0
[ "$claim" = "null" ] && exit 0

job=$(jq -r .id <<<"$claim")
fence=$(jq -r .fence <<<"$claim")
repo=$(jq -r .repo <<<"$claim")
base=$(jq -r .base <<<"$claim")
task=$(jq -r .task <<<"$claim")

wt="$WORK/$job"
# One target directory per worker, reused across jobs. A worker runs one job at
# a time, so this is never shared by two concurrent builds, and it keeps the
# incremental state warm between jobs.
target="$WORK/$WORKER.target"
log="$LOGS/$job.log"

heartbeat=""
cleanup() {
    if [ -n "$heartbeat" ]; then kill "$heartbeat" 2>/dev/null || true; fi
    git -C "$REPOS/$repo.git" worktree remove --force "$wt" 2>/dev/null || rm -rf "$wt"
}
trap cleanup EXIT

# --- prepare ----------------------------------------------------------------
git -C "$REPOS/$repo.git" worktree add --detach "$wt" "$base" >>"$log" 2>&1
mkdir -p "$target"
export CARGO_TARGET_DIR="$target"
export CARGO_INCREMENTAL=0

post "/jobs/$job/start" "{\"fence\":$fence}" >/dev/null

# --- stay alive -------------------------------------------------------------
# A heartbeat every third of the ttl. If renewal is refused the fence is stale,
# which means the job already moved on; stop renewing and let the run be refused
# at the report.
(
    every=$(( TTL_MS / 3000 ))
    [ "$every" -lt 1 ] && every=1
    while sleep "$every"; do
        post "/jobs/$job/heartbeat" "{\"fence\":$fence}" >/dev/null || exit 0
    done
) &
heartbeat=$!

# --- run --------------------------------------------------------------------
status=0
"$AGENT_CMD" "$wt" "$task" "$log" >>"$log" 2>&1 || status=$?

# --- report -----------------------------------------------------------------
if [ "$status" -eq 0 ] && git -C "$wt" rev-parse -q --verify HEAD >/dev/null; then
    git -C "$wt" push origin "HEAD:refs/heads/job/$job" >>"$log" 2>&1 || status=1
fi

if [ "$status" -eq 0 ]; then
    post "/jobs/$job/result" "{\"fence\":$fence,\"outcome\":\"succeeded\"}" >/dev/null \
        || echo "stale fence on $job: the result was refused" >&2
else
    post "/jobs/$job/result" "{\"fence\":$fence,\"outcome\":\"failed\"}" >/dev/null \
        || echo "stale fence on $job: the failure was refused" >&2
fi
