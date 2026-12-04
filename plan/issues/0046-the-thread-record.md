---
id: 0046-the-thread-record
blocked-by: []
budget: 2
touches: [src/core/thread.ts, src/thread.ts, src/main.ts, test/thread.test.ts, README.md, AGENTS.md]
brief: plan/issues/0046-the-thread-record.md
resolves: [work-item-file-in-repo]
approved: 2026-12-03
size: M
---
# The thread record

Accepted by the owner, 2026-12-03. Written by the principal.

Part of the controller design the owner accepted on 2026-12-03
(`plan/amendments/0004-2026-12-03-the-controller.md`).

Loom keeps no record of the thing the owner approves. A job is one attempt, a
fix is a retry under another id, a land is one branch, and a lane is a row in
`LANES.md` that each job edits by hand. On 3 Dec a worker wrote the wrong state
into its own lane row, and two jobs' rows collided at the gate.

A thread is one approved issue on one target, from approval to `main`.

## Seam

The weaver's store and everything that asks how an issue stands.

## What to build

- `src/core/thread.ts` holds the thread's type and its legal transitions, as
  pure functions with no clock and no store.
  - The fields are target, issue, input commit, model, budget in micro-USD, budget in
    attempts, state, attempts (job ids in order), spent in micro-USD, candidate
    (branch and head commit), landed commit, reason, and the created and updated times.
  - States: `waiting`, `ready`, `running`, `candidate`, `landed`, `parked`.
    `landed` is terminal. `parked` leaves only by a person's word.
  - One function per transition. Each returns the next thread or a named
    refusal, and never throws for a refusal.
- `src/thread.ts` holds `ThreadDb`, a table in the weaver's store with one row
  per target and issue. Every write goes through a transition function, inside
  one transaction, and appends one row to a `thread_events` table that nothing
  updates or deletes.
- `loom lanes [--repo=NAME]` prints one line per thread: issue, state, attempts,
  spend, and the landed commit or the reason. With no threads it prints nothing
  and exits 0.
- `README.md` and `AGENTS.md` name the verb and the six states.

## Invariants

1. A thread moves only by a legal transition. (Tier 4: a property test in
   `test/thread.test.ts` generates sequences of transitions and asserts that
   every reachable thread satisfies the state's own rules: a `landed` thread
   has a landed commit, a `candidate` has a head commit, a `parked` has a
   reason, attempts never shrink, and spend never falls.)
2. `landed` is terminal. (Tier 4: the same property, no transition leaves it.)
3. A write and its event commit together or not at all. (Tier 6: a test throws
   inside the transaction and reads both tables.)

Add `fast-check` as a development dependency for the property tests. The org's
proof stack names it for the TypeScript side (`design/proofs.md`). Commit the
lock file with it.

## Definition of done

`./checks` exits 0. `test/thread.test.ts` passes and its cases fail on the base.
`loom lanes` exits 0 on an empty store.

## Verification

```sh
./checks
node --test test/thread.test.ts
./bin/loom issue check plan/issues/0046-the-thread-record.md
```

## Non-goals

- Creating threads from approved issues, or deciding anything. 0047 and 0048.
- Removing `fix.db`, the weaver's issue table or `LANES.md`. 0048 does that
  once the tick uses this record.
- Editing `LANES.md`. The principal keeps that file until 0048 retires it.

## Surface delta

added: `src/core/thread.ts`, `src/thread.ts`, the `lanes` verb, `test/thread.test.ts`, the development dependency `fast-check`

modified: `src/main.ts`, `README.md`, `AGENTS.md`, `package.json`, `package-lock.json`

## Size

M
