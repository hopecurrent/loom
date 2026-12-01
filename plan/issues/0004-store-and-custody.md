---
id: 0004-store-and-custody
priority: 40
blocked-by: [0003]
touches: [src/store.ts, src/schema.sql, test/store.test.ts]
brief: plan/issues/0004-store-and-custody.md
---
# Task: Store and the custody transaction

Epic: `plan/goal.md`. Jobs, leases and events in SQLite, with one transaction that takes custody and one writer. The fence is the invariant; the store is where it is enforced.

## Seam

the one transaction that takes custody

## What to build

- `src/store.ts` uses `node:sqlite`, WAL, and one connection per process
- claim is a single `BEGIN IMMEDIATE … COMMIT`; two concurrent claims cannot both succeed
- a result carrying a stale fence is refused and the row is unchanged
- `reap` selects expired leases and advances the fence in the same transaction
- an events table records every state change with a monotonic id

## Invariants

1. one writer; a claim is `BEGIN IMMEDIATE` through `COMMIT`
2. a result with a stale fence is refused and changes nothing
3. a reap advances the fence in the same transaction

## Mechanism, by tier

- Tier 2: no caller reads jobs outside the store
- Tier 4 is a property. Two concurrent claims cannot both win
- Tier 5: two connections race a claim on one file
- Tier 6: a stale result leaves the row byte-identical

## Steps

1. schema and store skeleton
2. the claim transaction
3. reap and refuse, with tests

## Definition of done

Claim is one `BEGIN IMMEDIATE` transaction and two concurrent claims cannot both win.
The store refuses a stale fence and leaves the row unchanged.
Reap advances the fence in the same transaction.
The event log records every change with a monotonic id.

## Verification

`node --test test/store.test.ts` passes.
`two_connections_cannot_both_take_the_same_job` races two connections on one file.
A stale result leaves the row byte-identical.

## Non-goals

- a second writer
- an ORM
- a cache in front of the store

## Surface delta

new: `src/store.ts`, `src/schema.sql`, `test/store.test.ts`

## Size

M
