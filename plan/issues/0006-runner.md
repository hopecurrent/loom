---
id: 0006-runner
priority: 60
blocked-by: [0005]
touches: [src/runner.ts, test/runner.test.ts]
brief: plan/issues/0006-runner.md
---
# Task: Runner: one job, one worktree, one log

Epic: `plan/goal.md`. Run a job's agent command in a prepared worktree, capture the log, enforce a timeout, and write a ledger row, the local execution unit that a sandbox replaces later.

Amended: 0003-2026-12-03-run-leaves-loom.md—`loom` has no `run` verb; `bin/loom-worker` claims a job and runs it with this module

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

## Definition of done

`loom run` claims a job, creates `var/worktrees/<id>` and runs `AGENT_CMD`.
The log is `var/log/<id>.log` and the exit code is the outcome.
A timeout kills the process group and reports failed.
A successful run leaves branch `job/<id>` and one ledger row.

## Verification

`node --test test/runner.test.ts` passes with a fake agent.
The timeout test starts a background child and proves that child is dead after the run.
A non-zero exit leaves the log and the branch, and the runner reports the run as failed.

## Non-goals

- a sandbox
- more than one job per process
- a credential that can write `main`

## Surface delta

new: `src/runner.ts`, `test/runner.test.ts`

## Size

M
