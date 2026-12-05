---
id: 0107-name-the-migration-action-for-each-status
blocked-by: [0106-open-a-thread-store-read-only]
budget: 1
touches: [src/core/migrate.ts, src/core/index.ts, specs/01-jobs.md, test/migrate-status.test.ts]
brief: plan/issues/0107-name-the-migration-action-for-each-status.md
resolves: []
approved: 2026-12-05
size: S
---
# Add a function that names the migration action for each status

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

A new version of loom goes into a new folder, beside the version that is running. The owner wants to move approved issues from the old install to the new one. No part of loom states which issues may move.

## Cause

Loom keeps one record for each approved issue. Loom calls that record a thread. A thread has one of six statuses. Loom's rules for threads are functions in `src/core` that read no clock and open no store. No such function says what a migration does with a thread of each status.

## Seam

One new file, `src/core/migrate.ts`, and one new line in `src/core/index.ts`. The new file imports the type `ThreadState` from `./thread.ts` and nothing else. Nothing calls the function yet.

## What to build

Build exactly what this section lists. Use the names, the signatures, and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- `src/core/migrate.ts` exports exactly these two names:

```ts
export type MigrationAction = "copy" | "move" | "leave" | "already-here";

export function actionForState(state: ThreadState): MigrationAction
```

- This table gives the result. The function never returns `already-here`. A later issue uses that value.

| `state` | result |
|---|---|
| `landed` | `copy` |
| `waiting`, `ready`, `parked` | `move` |
| `running`, `candidate` | `leave` |

- Write the function as a `switch` over `state` with no `default` branch, so that `tsc` refuses a seventh status that has no row.
- `src/core/index.ts` gains the line `export * from "./migrate.ts";` after the line for `./decide.ts`.
- Add the rule `JOB-migrate-status` to section 2 of `specs/01-jobs.md`, after `JOB-thread-read-only`. The rule holds the table.

## Definition of done

`./checks` exits 0. `test/migrate-status.test.ts` is the one test file for `JOB-migrate-status`. The cases open no store and make no folder.

The test file has two cases:

1. The six calls give these results: `landed` gives `copy`; `waiting`, `ready`, and `parked` give `move`; `running` and `candidate` give `leave`. This case fails on the base.
2. For every member of `THREAD_STATES` from `src/core/thread.ts`, the result is one of `copy`, `move`, and `leave`.

## Verification

```sh
./checks
node --test test/migrate-status.test.ts
./bin/loom issue check plan/issues/0107-name-the-migration-action-for-each-status.md
```

## Non-goals

- Moving a thread that is `running` or `candidate`. Work that has started finishes in the install where the work started.
- Comparing the threads of two installs.
- Any command.
- Editing `LANES.md`.

## Surface delta

added: `src/core/migrate.ts`, `actionForState`, `MigrationAction`, `test/migrate-status.test.ts`, `JOB-migrate-status`

modified: `src/core/index.ts`, `specs/01-jobs.md`

## Size

S
