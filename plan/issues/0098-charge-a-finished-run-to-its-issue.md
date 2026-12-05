---
id: 0098-charge-a-finished-run-to-its-issue
blocked-by: [0099-update-the-base-branch-before-each-pass]
budget: 1
touches: [src/tick.ts, src/ledger.ts, specs/01-jobs.md, test/tick-spend.test.ts]
brief: plan/issues/0098-charge-a-finished-run-to-its-issue.md
resolves: []
approved: 2026-12-05
size: S
---
# Charge a finished run's cost to its issue

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

Each approved issue has a spending budget. The budget never stops an issue, because loom records every issue's spending as zero. `loom lanes` shows `$0.0000` for an issue after paid runs.

## Cause

Loom keeps one record for each approved issue. Loom calls that record a thread. The record has a field for the money spent, `spentMicroUsd`.

Two functions can raise that field. `fail` takes an amount and defaults to zero (`src/core/thread.ts:299`). `charge` takes an amount (`src/thread.ts:305`).

The scheduler pass calls `fail` with no amount, in `endAttempt` (`src/tick.ts:907`). No code calls `charge`.

The cost of each run does exist. The worker writes one row to the cost ledger for each run, with the run id `<job id>#<fence>` (`src/runner.ts:1335`).

## Seam

The two places where the scheduler pass records the end of a run: `endAttempt` and `settleCandidates` in `src/tick.ts`. The scheduler function `decide` does not change. It already compares the spending with the budget (`src/core/decide.ts:262`).

## What to build

- The ledger gains a method that returns the total cost of all rows for one job id.
- When the scheduler pass records a failed run, it passes that total to `fail`.
- When the scheduler pass records a successful run, it adds that total with `charge`, in the same pass.
- Loom charges a run once. A second pass over the same finished run adds nothing.
- `specs/01-jobs.md` gains the rule `JOB-issue-spend`: an issue's recorded spending is the sum of the ledger rows of its runs.

## Definition of done

`./checks` exits 0. `test/tick-spend.test.ts` is the one test file for `JOB-issue-spend`. It has four cases:

1. A failed run with a ledger row of 1,000 micro-USD leaves the issue's spending at 1,000. This case fails on the base.
2. A successful run with a ledger row leaves the issue's spending at that row's cost.
3. Two passes over the same finished run leave the spending unchanged after the first.
4. An issue whose spending has reached its budget gets no new run, and the pass stops the issue with a reason that names both amounts.

The test removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_PREFIX` from the environment that it gives to git, as `test/approved.test.ts` does.

## Verification

```sh
./checks
node --test test/tick-spend.test.ts
./bin/loom issue check plan/issues/0098-charge-a-finished-run-to-its-issue.md
```

## Non-goals

- Any change to the ledger's prices or to the limit for one run.
- Any change to `decide`.
- Correcting the spending of issues that already finished.
- Editing `LANES.md`.

## Surface delta

added: `test/tick-spend.test.ts`, `JOB-issue-spend`, one ledger method

modified: `src/tick.ts`, `src/ledger.ts`, `specs/01-jobs.md`

## Size

S
