---
id: 0096-tick-starts-a-waiting-thread
blocked-by: []
budget: 1
touches: [src/core/decide.ts, specs/01-jobs.md, test/decide-waiting.test.ts, GETTING-STARTED.md]
brief: plan/issues/0096-tick-starts-a-waiting-thread.md
resolves: []
approved: 2026-12-04
size: S
---
# Start an approved issue once its blockers have landed

Accepted by the owner, 2026-12-04. Written by the principal.

## Problem

After `loom approve` accepts an issue, no worker ever starts that issue.

## Cause

Loom keeps one record for each approved issue. Loom calls that record a thread. Each thread has a status, and a new thread has the status `waiting`.

The scheduler is the function `decide` in `src/core/decide.ts`. The scheduler creates a job only for a thread with the status `ready`. For a `waiting` thread the scheduler returns no action, at the line `if (thread.state === "waiting") return [];`.

No command changes `waiting` to `ready`. The tests do not show the fault, because each test sets the status to `ready` itself. See `makeReady` in `test/tick-land.test.ts`.

The code that queues a job already handles a `waiting` thread. `enqueueAttempt` in `src/tick.ts` sets a `waiting` thread to `ready` before it queues the job. The only missing part is in the scheduler.

## Seam

The scheduler function `decide`. `src/tick.ts` and the thread store stay as they are.

## What to build

- For a `waiting` thread whose blockers have all landed, `decide` returns the same `enqueue` action that it returns for a `ready` thread. The same limits apply. Those limits are the day's spending cap, the allowed models, the thread's budgets, and the rule of one live job for each thread.
- For a `waiting` thread with a blocker that has not landed, `decide` returns no action, as it does now.
- `specs/01-jobs.md` gains the rule `JOB-waiting-starts`, which says that a waiting thread starts when its blockers have landed.
- `GETTING-STARTED.md` loses the sentence that says a person moves a thread to `ready`.

## Definition of done

`./checks` exits 0. `test/decide-waiting.test.ts` is the one test file for `JOB-waiting-starts`. It has four cases:

1. A waiting thread with no blockers gets one `enqueue` action. This case fails on the base.
2. A waiting thread behind a blocker that has not landed gets no action.
3. A waiting thread gets no `enqueue` action when the day's spending has reached the cap.
4. In a temporary repository and a temporary store, the test runs `loom approve` and then two passes of the tick with a stand-in agent. It asserts that the job exists, and the test itself never sets the status to `ready`.

The tests that set the status to `ready` themselves stay as they are.

The test removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_PREFIX` from the environment that it gives to git, as `test/approved.test.ts` does.

## Verification

```sh
./checks
node --test test/decide-waiting.test.ts
./bin/loom issue check plan/issues/0096-tick-starts-a-waiting-thread.md
```

## Non-goals

- A command that sets a thread to `ready`.
- Any change to the allowed status changes of a thread.
- Editing `LANES.md`.

## Surface delta

added: `test/decide-waiting.test.ts`, `JOB-waiting-starts`

modified: `src/core/decide.ts`, `specs/01-jobs.md`, `GETTING-STARTED.md`

## Size

S
