---
id: 0108-plan-a-migration
blocked-by: [0107-name-the-migration-action-for-each-status]
budget: 1
touches: [src/core/migrate.ts, specs/01-jobs.md, test/migrate-plan.test.ts]
brief: plan/issues/0108-plan-a-migration.md
resolves: []
approved: 2026-12-05
size: S
---
# Add a function that plans a migration between two installs

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

`actionForState` says what a migration does with a thread of each status. A migration also has to skip a thread that the new install already holds, and the owner wants to move one repository at a time. No function applies those two rules to the threads of two installs.

## Cause

Loom keeps one record for each approved issue. Loom calls that record a thread. Each install has its own threads. No function compares the threads of two installs.

## Seam

Two new exports in `src/core/migrate.ts`. The file gains an import of the type `Thread` from `./thread.ts`. The function reads no clock, opens no store, and writes nothing. No command calls the function yet.

## What to build

Build exactly what this section lists. Use the names, the signatures, and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- `src/core/migrate.ts` gains exactly these two exports:

```ts
export interface MigrationStep {
  thread: Thread;
  action: MigrationAction;
}

export function planMigration(
  from: readonly Thread[],
  here: readonly Thread[],
  repo?: string,
): MigrationStep[]
```

- `from` holds the threads of the old install, and `here` holds the threads of the new install.
- With `repo`, the function first drops every thread of `from` whose `target` differs from `repo`.
- The function returns one step for each thread that remains, in the order of `from`.
- The first row of this table that matches decides the action of a step.

| the thread from `from` | action |
|---|---|
| `here` holds a thread with the same `target` and the same `issue` | `already-here` |
| any other thread | `actionForState(thread.state)` |

- The function changes neither array and no thread.
- Add the rule `JOB-migrate-plan` to section 2 of `specs/01-jobs.md`, after `JOB-migrate-status`. The rule holds the table and the two points before the table.

## Definition of done

`./checks` exits 0. `test/migrate-plan.test.ts` is the one test file for `JOB-migrate-plan`. The cases open no store and make no folder.

Every case uses this thread, with the named fields changed:

```ts
const BASE: Thread = {
  target: "app", issue: "0001-a", inputCommit: "a".repeat(40), model: "m",
  budgetMicroUsd: 1_000_000, budgetAttempts: 2, state: "waiting", attempts: [],
  spentMicroUsd: 0, candidate: null, landedCommit: null, reason: null,
  createdAt: 1000, updatedAt: 2000,
};
```

The test file has four cases:

1. `from` holds six threads with the issues `0001-a` to `0006-f` and the states `waiting`, `ready`, `running`, `candidate`, `landed`, and `parked`, in that order. `here` is empty. The actions are `move`, `move`, `leave`, `leave`, `copy`, and `move`, in that order. This case fails on the base.
2. With the same `from`, and `here` equal to `from`, every action is `already-here`.
3. `from` holds `BASE` and a copy of `BASE` with `target: "web"`. `here` holds `BASE`. With `repo` set to `web`, the result has length 1, its thread has the target `web`, and its action is `move`.
4. For case 1's input, the threads of the steps are the threads of `from` in the same order. A second call returns a result that is `deepEqual` to the first.

## Verification

```sh
./checks
node --test test/migrate-plan.test.ts
./bin/loom issue check plan/issues/0108-plan-a-migration.md
```

## Non-goals

- Reading or writing a store.
- Any command.
- Editing `LANES.md`.

## Surface delta

added: `planMigration`, `MigrationStep`, `test/migrate-plan.test.ts`, `JOB-migrate-plan`

modified: `src/core/migrate.ts`, `specs/01-jobs.md`

## Size

S
