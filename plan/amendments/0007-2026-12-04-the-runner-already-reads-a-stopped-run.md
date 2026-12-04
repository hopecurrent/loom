---
affects: [0052, 0053]
owner: the owner
expires: 0076
status: closed
---
# The runner already reads a stopped run

On 2026-12-04 issue 0052 ran to its 30-minute limit and landed no commit. It
cost $0.027. The fault was in the brief. It told the worker to change the
runner, and to write a test that fails on the base. The runner was right
already, so no such test exists, and the worker changed how the runner stops a run to
make one. The owner accepted 0076 in its place on 4 Dec.

The change is permanent. No deferral waits to expire, and the `Amended:` line
at the top of each issue is the catch-up.

## What the tree said

The line numbers are those of commit `495732b`, before the `Amended:` lines.

- `plan/issues/0052-a-stopped-run-records-its-spend.md`, line 28: "When a run ends for any cause, the runner prices the usage file's lines with"
- `plan/issues/0053-the-run-cap.md`, line 3: "blocked-by: [0052-a-stopped-run-records-its-spend]"

## What it says now

- The runner reads the usage file when a run ends for any cause, and adds up
  every line (`src/runner.ts`, `readUsage`). It does not change.
- The deployment's agent script wrote its usage lines once, after the agent
  ended by itself. A stopped agent wrote none, and the ledger said $0.
- 0076 adds a reference agent script that writes one line for each reply as it
  arrives.

## What each issue does

- `0052`: nothing. It does not run. 0076 replaces it.
- `0053`: waits on 0076, and no longer on 0052.
