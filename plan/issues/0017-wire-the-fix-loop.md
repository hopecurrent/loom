---
id: 0017-wire-the-fix-loop
priority: 95
blocked-by: [0010]
touches: [src/runner.ts, src/session.ts, test/fix.test.ts]
brief: plan/issues/0017-wire-the-fix-loop.md
size: S
---
# Wire the fix loop

Epic: `plan/goal.md`. 0010 built `onFailure`, `failureFromLand`,
`failureFromRun`, and `fixGuard`, and left them uncalled. The call site is
`src/runner.ts` and `src/session.ts`, not 0010's surface. This lane is the call
site.

## Seam

a red run or a red land, and the queue that heals it without a person

## What to build

- `src/runner.ts` calls `onFailure(failureFromRun(...))` after a failed
  `runJob` when the job names an issue. The issue is the task file's base name,
  or the one a `fix:` source already carries
- `src/session.ts` gets the same call for a failed session run, so a batch
  heals without a person
- the land path calls `onFailure(failureFromLand(...))` when `land` returns
  `checks-failed` or `policy`, with the failed head
- a run that succeeded, or whose fence went stale, enqueues no fix

## Invariants

1. one fix task per failed head, idempotent, as `src/fix.ts` already decides
2. a successful run and a stale fence enqueue no fix
3. the fix guard still refuses a diff that touches the checks or the test setup

## Definition of done

A failed `loom run` on a job whose task names an issue leaves exactly one
`fix-<issue>-<head12>` job queued and one task file under `var/fix/`.
A second failure at the same head adds neither, and so does a successful run.
`./checks` passes.

## Verification

`node --test test/fix.test.ts test/runner.test.ts` proves the three cases, and
`./checks` passes. Then one real failed run with `AGENT_CMD` set shows the fix
job in `loom leases` and the task text in `var/fix/`.

## Non-goals

- changing the rules or the cap in `src/fix.ts`
- a `loom fix` verb
- landing a fix, which the land path already refuses when the diff is bad
- the session sentence's wording

## Surface delta

Adds a call and an option in `src/runner.ts` and `src/session.ts`; adds tests to
`test/fix.test.ts`. No schema change and no new database.

## Size

S
