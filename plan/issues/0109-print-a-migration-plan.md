---
id: 0109-print-a-migration-plan
blocked-by: [0108-plan-a-migration]
budget: 1
touches: [src/migrate.ts, specs/01-jobs.md, test/migrate-lines.test.ts]
brief: plan/issues/0109-print-a-migration-plan.md
resolves: []
approved: 2026-12-05
size: S
---
# Add a function that prints a migration plan

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

`planMigration` returns the steps of a migration between two installs of loom. The owner has no readable form of those steps.

## Cause

No function turns a step into a line of text.

## Seam

One new file, `src/migrate.ts`, with one function. The file imports `MigrationStep` from `./core/index.ts` and nothing else. No command calls the function yet.

## What to build

Build exactly what this section lists. Use the names, the signatures, and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- `src/migrate.ts` exports this function:

```ts
export function migrationLines(steps: readonly MigrationStep[], dryRun: boolean): string[]
```

- The function returns one line for each step, in order, and then one last line.
- The line of a step is `migrate TARGET: ISSUE, STATE, WORD`. `TARGET`, `ISSUE`, and `STATE` are fields of the step's thread. This table gives `WORD`.

| action | `WORD` | `WORD` when `dryRun` is true |
|---|---|---|
| `copy` | `copied` | `would copy` |
| `move` | `moved` | `would move` |
| `leave` | `left` | `left` |
| `already-here` | `already here` | `already here` |

- The last line is `migrate: A copied, B moved, C left, D already here`. `A`, `B`, `C`, and `D` are the counts of the four actions. When `dryRun` is true, the last line is `migrate: A would copy, B would move, C left, D already here`.
- Add the rule `JOB-migrate-lines` to section 2 of `specs/01-jobs.md`, after `JOB-migrate-plan`. The rule holds the two line formats and the table.

## Definition of done

`./checks` exits 0. `test/migrate-lines.test.ts` is the one test file for `JOB-migrate-lines`. The cases open no store.

Every case uses this thread, with the named fields changed:

```ts
const BASE: Thread = {
  target: "app", issue: "0001-a", inputCommit: "a".repeat(40), model: "m",
  budgetMicroUsd: 1_000_000, budgetAttempts: 2, state: "waiting", attempts: [],
  spentMicroUsd: 0, candidate: null, landedCommit: null, reason: null,
  createdAt: 1000, updatedAt: 2000,
};
```

The test file has three cases:

1. The steps are a `copy` of `0001-a` in state `landed`, a `move` of `0002-b` in state `waiting`, a `leave` of `0003-c` in state `running`, and an `already-here` of `0004-d` in state `parked`. With `dryRun` false, the result is exactly these five lines. This case fails on the base.

```text
migrate app: 0001-a, landed, copied
migrate app: 0002-b, waiting, moved
migrate app: 0003-c, running, left
migrate app: 0004-d, parked, already here
migrate: 1 copied, 1 moved, 1 left, 1 already here
```

2. With the same steps and `dryRun` true, lines 1, 2, and 5 end differently. Line 1 ends with `would copy`, line 2 ends with `would move`, and line 5 is `migrate: 1 would copy, 1 would move, 1 left, 1 already here`.
3. With no steps and `dryRun` false, the result is the one line `migrate: 0 copied, 0 moved, 0 left, 0 already here`.

## Verification

```sh
./checks
node --test test/migrate-lines.test.ts
./bin/loom issue check plan/issues/0109-print-a-migration-plan.md
```

## Non-goals

- Any command.
- Columns, colors, or JSON output.
- Editing `LANES.md`.

## Surface delta

added: `src/migrate.ts`, `migrationLines`, `test/migrate-lines.test.ts`, `JOB-migrate-lines`

modified: `specs/01-jobs.md`

## Size

S
