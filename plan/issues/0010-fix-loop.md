---
id: 0010-fix-loop
priority: 90
blocked-by: [0007, 0009]
touches: [src/fix.ts, test/fix.test.ts]
brief: plan/issues/0010-fix-loop.md
---
# Task: Fix loop: red to a new task

Epic: `plan/goal.md`. A failed land or a failed run becomes a new task carrying the branch, the failing output and the rule that the checks belong to the repository, not to the fix.

## Seam

failure: what happens between a red run and a person

## What to build

- a failed run enqueues one fix task, idempotent on the branch head
- the fix task text contains the failing command, the last 200 lines of output, and the issue's definition of done
- two attempts, then the issue is marked `needs:human` and no more fix tasks are created
- a fix run may not modify `.loom/checks` or the test configuration; the land refuses a diff that touches them

## Invariants

1. one fix task per failed head, idempotent
2. the fix prompt carries the failing output and the definition of done
3. two attempts, then `needs:human`; never a third

## Mechanism, by tier

- Tier 3: attempts are counted on the branch head
- Tier 5: a fixture failure produces the expected task text
- Tier 6: a fix diff that touches the checks are refused

## Steps

1. detect the failure
2. compose the task
3. the cap and the label

## Definition of done

A failed run or a red land creates one fix task per failed head.
The task carries the failing command, the last 200 lines, and the definition of done.
Two attempts, then `needs:human`, and never a third.
`landFix` refuses a fix diff that touches the checks or the test setup.

## Verification

`node --test test/fix.test.ts` passes.
A replay at the same head adds no second job.
A third failed head writes the label and enqueues no job.

## Non-goals

- a third attempt
- judging whether a fix is good
- a `loom fix` verb

## Surface delta

new: `src/fix.ts`, `test/fix.test.ts`
changed: `src/land.ts`

## Size

M
