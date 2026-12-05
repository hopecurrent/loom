---
id: 0110-write-a-migration-plan-to-the-stores
blocked-by: [0109-print-a-migration-plan]
budget: 1
touches: [src/migrate.ts, specs/01-jobs.md, test/migrate-write.test.ts]
brief: plan/issues/0110-write-a-migration-plan-to-the-stores.md
resolves: []
approved: 2026-12-05
size: S
---
# Add a function that writes a migration plan to two stores

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

`planMigration` returns the steps of a migration between two installs of loom. Nothing carries those steps out.

## Cause

Loom keeps one record for each approved issue. Loom calls that record a thread. No function writes a planned step to the thread stores of the two installs.

## Seam

One new function in `src/migrate.ts`. The function writes through two methods of `ThreadDb` that exist, `copyIn` and `park`, and through no other method. `src/migrate.ts` imports the type `ThreadDb` from `./thread.ts`. No command calls the function yet.

## What to build

Build exactly what this section lists. Use the names, the signatures, and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- `src/migrate.ts` exports these two names:

```ts
export interface MigrationStores {
  from: ThreadDb;     // the old install's store, open for writing
  here: ThreadDb;     // the new install's store
  fromDir: string;    // the folder of the old install
  hereDir: string;    // the folder of the new install
  now: number;
}

export function applyMigration(steps: readonly MigrationStep[], stores: MigrationStores): void
```

- The function handles the steps in order. The action of a step decides the calls.

| action | calls |
|---|---|
| `copy` | `here.copyIn(step.thread, now, "from " + fromDir)` |
| `move` | the same `copyIn` call, then `from.park(target, issue, now, "moved to " + hereDir)` |
| `leave`, `already-here` | none |

- When `copyIn` returns `ok: false`, the function makes no `park` call for that step and goes on to the next step.
- When `park` returns `ok: false` with the reason `parked`, the function goes on to the next step. The old thread keeps its own reason.
- When `park` returns `ok: false` with another reason, the function throws `new Error("migrate TARGET: ISSUE: " + message)`, with the step's target, its issue, and the refusal's message. The steps before that one stay written.
- Add the rule `JOB-migrate-write` to section 2 of `specs/01-jobs.md`, after `JOB-migrate-lines`. The rule holds the table and the three points after the table.

## Definition of done

`./checks` exits 0. `test/migrate-write.test.ts` is the one test file for `JOB-migrate-write`. Each case makes two folders, `old` and `new`, in a new temporary folder, and opens `var/weaver.db` in each with `ThreadDb.open`. Each case removes the temporary folder at the end. `now` is 9000. The test puts a thread into the old store with `copyIn`.

Every case uses this thread, with the named fields changed:

```ts
const BASE: Thread = {
  target: "app", issue: "0001-a", inputCommit: "a".repeat(40), model: "m",
  budgetMicroUsd: 1_000_000, budgetAttempts: 2, state: "waiting", attempts: [],
  spentMicroUsd: 0, candidate: null, landedCommit: null, reason: null,
  createdAt: 1000, updatedAt: 2000,
};
```

The test file has five cases:

1. The old store holds `BASE`. A `move` step for that thread leaves `BASE` in the new store, equal by `assert.deepEqual`. The old thread has the state `parked` and the reason `moved to ` followed by the path of `new`. This case fails on the base.
2. The old store holds `BASE` with `state: "landed"` and `landedCommit: "b".repeat(40)`. A `copy` step leaves that thread in the new store. The old thread still equals the thread that went in.
3. The old store holds `BASE` with `state: "running"`. A `leave` step and an `already-here` step for that thread leave the new store with no thread, and the old thread still equals the thread that went in.
4. The old store holds `BASE` with `state: "parked"` and the reason `0001-a is no longer approved: the owner said so`. After a `move` step, the thread in the new store and the thread in the old store both have that reason. `resume` from `src/approve.ts`, called with the new store, throws an `ApproveError`.
5. After case 1's call, a second call with the same steps leaves both `all()` results equal to their values after the first call.

## Verification

```sh
./checks
node --test test/migrate-write.test.ts
./bin/loom issue check plan/issues/0110-write-a-migration-plan-to-the-stores.md
```

## Non-goals

- Moving jobs, leases, worktrees, logs, the cost ledger, or the record of the merge step. A moved issue starts its next attempt from the commit of its approval.
- Checking that the clone of the new install holds the commit of each moved issue.
- Any command.
- Editing `LANES.md`.

## Surface delta

added: `applyMigration`, `MigrationStores`, `test/migrate-write.test.ts`, `JOB-migrate-write`

modified: `src/migrate.ts`, `specs/01-jobs.md`

## Size

S
