# 0010. Fix loop: red check to new task

Phase: 4 — loop · depends on: 0008 · size: M

## Goal

A failed check on a `job/*` PR becomes a new task with the branch, the log tail
and the issue's definition of done. Two attempts, then a human.

## Definition of done

- [ ] `workflow_run` completion with failure on a `job/*` head creates a fix task once
- [ ] the fix prompt contains the branch, the failing check name, the last 200 lines of the log, and the rule that the bar must not change
- [ ] a second failure labels the issue `needs:human` and notifies
- [ ] a fix run touches no file outside the repository's source tree (bar and workflows are refused)

## Verification

a fixture run with a red check produces the expected task text; a real flaky test is driven through two attempts

## Non-goals

no semantic conflict resolution, no bisect

## Surface delta

new: `src/fix.ts`, `workflow_run` webhook branch
