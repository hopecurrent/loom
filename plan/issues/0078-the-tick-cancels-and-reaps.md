---
id: 0078-the-tick-cancels-and-reaps
blocked-by: [0077-the-tick-opens-a-thread-and-queues-a-job]
budget: 1
touches: [src/tick.ts, test/tick-cancel.test.ts]
brief: plan/issues/0078-the-tick-cancels-and-reaps.md
resolves: []
approved: 2026-12-04
size: S
---
# The tick cancels a job and reaps a lost lease

Accepted by the owner, 2026-12-04, who asked for smaller issues that run side by side. Written by the principal.

Amendment `0008-2026-12-04-smaller-and-side-by-side.md` split a larger issue into this one and its neighbours.

The tick applies `open-thread` and `enqueue` (0077). This issue adds two more kinds of action.

## Seam

The timer and loom.

## What to build

- The tick applies `cancel` and `reap`, in the order `decide` returned them.
- Each action runs in its own transaction, and the thread's transition (0046)
  commits with it.
- `park`, `notify`, `land`, and `remove-worktree` still print only.

## Definition of done

`./checks` exits 0. `test/tick-cancel.test.ts` uses a temporary repository. A job whose issue lost its approval ends cancelled after one tick. A lease past its deadline ends reaped after one tick. A tick stopped after either action leaves a state the next tick completes. Each case fails on the base.

## Verification

```sh
./checks
node --test test/tick-cancel.test.ts
./bin/loom issue check plan/issues/0078-the-tick-cancels-and-reaps.md
```

## Non-goals

- `park` and `notify` (0079).
- Landing (0067).
- Editing `LANES.md`.

## Surface delta

added: `test/tick-cancel.test.ts`

modified: `src/tick.ts`

## Size

S
