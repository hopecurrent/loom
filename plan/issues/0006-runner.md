---
id: 0006-runner
priority: 60
blocked-by: [0005]
touches: [src/runner.ts, test/runner.test.ts]
brief: plan/issues/0006-runner.md
---
# Task: Runner: one job, one worktree, one log

Epic: `plan/goal.md`. Run a job's agent command in a prepared worktree, capture the log, enforce a timeout, and write a ledger row, the local execution unit that a sandbox replaces later.

## Seam

a job and a machine: what one run is allowed to do

## What to build

- `loom run` claims a job, creates `var/worktrees/<id>` from the job's base, and runs `AGENT_CMD` with an allowlisted environment
- stdout/stderr go to `var/log/<id>.log`; the exit code is the outcome
- a timeout kills the process group and reports `failed`
- a ledger row is written for the run, with wall clock and project
- a successful run leaves a branch `job/<id>` in the worktree

## Invariants

1. one worktree per run, under `var/worktrees/<id>`
2. the child gets an allowlisted environment, never the whole one
3. a timeout kills the process group, not just the child

## Mechanism, by tier

- Tier 2: the runner is the only code that spawns an agent
- Tier 5 runs a fake agent in a temp repository (success, non-zero, timeout)
- Tier 6: a kill leaves the log and the branch, and the run is `failed`

## Steps

1. prepare the worktree
2. run with a timeout and a log
3. record the run in the ledger
