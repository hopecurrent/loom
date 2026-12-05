---
id: 0100-add-loom-resume
blocked-by: [0098-charge-a-finished-run-to-its-issue]
budget: 1
touches: [src/approve.ts, src/main.ts, src/cli.ts, specs/01-jobs.md, test/resume.test.ts, GETTING-STARTED.md]
brief: plan/issues/0100-add-loom-resume.md
resolves: []
size: S
---
# Add `loom resume` to restart a stopped issue

Issue 0100b replaces this issue, and this issue does not run. This issue waited on 0098. The work of 0098 landed by hand on 2026-12-05, and the released copy still shows 0098 as running, so this issue could never start.

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

When loom stops an issue, the owner has no command to start it again. The issue stays stopped until someone edits the store by hand.

## Cause

Loom keeps one record for each approved issue. Loom calls that record a thread. A stopped thread has the status `parked`.

The store already has the method that moves a thread from `parked` to `ready`: `release` in `src/thread.ts:291`. No command calls it.

The command has the name `resume` because "release" already means a published version of loom.

## Seam

One new command beside `withdraw`, in `src/approve.ts` and `src/main.ts`. The store and the scheduler stay as they are.

## What to build

- `loom resume --repo=NAME --issue=ID [--reason=TEXT]` moves a `parked` thread to `ready` and prints one line that names the repository, the issue, and the new status.
- The command exits 1, and changes nothing, in three cases: no thread has that id; the thread is not `parked`; the owner withdrew the issue. A withdrawn thread carries the sentence in `NO_LONGER_APPROVED` (`src/core/decide.ts`).
- The command exits 2 on a missing or unknown flag, and prints its usage line.
- `loom` with no arguments lists the command.
- `specs/01-jobs.md` gains the rule `JOB-resume`.
- `GETTING-STARTED.md` describes the command next to `withdraw`.

## Definition of done

`./checks` exits 0. `test/resume.test.ts` is the one test file for `JOB-resume`. It has five cases, each in a temporary store:

1. A parked thread becomes `ready`, and the next pass with a stand-in agent queues a job for it. This case fails on the base.
2. The command refuses a thread that is not parked, with exit status 1.
3. The command refuses a withdrawn thread, with exit status 1.
4. The command refuses an unknown issue id, with exit status 1.
5. A missing `--issue` gives exit status 2 and the usage line.

## Verification

```sh
./checks
node --test test/resume.test.ts
./bin/loom issue check plan/issues/0100-add-loom-resume.md
```

## Non-goals

- Raising an issue's budget. An issue that stopped because its budget ran out stops again on the next pass.
- Approving a withdrawn issue again.
- Editing `LANES.md`.

## Surface delta

added: `loom resume`, `test/resume.test.ts`, `JOB-resume`

modified: `src/approve.ts`, `src/main.ts`, `src/cli.ts`, `specs/01-jobs.md`, `GETTING-STARTED.md`

## Size

S
