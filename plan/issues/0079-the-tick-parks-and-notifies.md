---
id: 0079-the-tick-parks-and-notifies
blocked-by: [0078-the-tick-cancels-and-reaps]
budget: 1
touches: [src/tick.ts, test/tick-park.test.ts]
brief: plan/issues/0079-the-tick-parks-and-notifies.md
resolves: []
approved: 2026-12-04
size: S
---
# The tick parks a thread and tells the owner

Accepted by the owner, 2026-12-04, who asked for smaller issues that run side by side. Written by the principal.

Amendment `0008-2026-12-04-smaller-and-side-by-side.md` split a larger issue into this one and its neighbours.

The tick applies the four queue actions (0077, 0078). This issue adds the last two that do not land.

## Seam

The timer and loom.

## What to build

- The tick applies `park` and `notify`, in the order `decide` returned them.
- A `park` runs in its own transaction, and the thread's transition (0046)
  commits with it.
- `notify` calls `NOTIFY_CMD` as the weaver does today.
- `land` and `remove-worktree` still print only.
- A fake `decide` that returns no action leaves every store's bytes unchanged.

## Definition of done

`./checks` exits 0. `test/tick-park.test.ts` uses a temporary repository and a fake `NOTIFY_CMD`. A thread past its attempts ends parked after one tick, and the command runs once with the issue's name. A tick with no action changes no store's bytes. Each case fails on the base.

## Verification

```sh
./checks
node --test test/tick-park.test.ts
./bin/loom issue check plan/issues/0079-the-tick-parks-and-notifies.md
```

## Non-goals

- Landing (0067).
- Removing the fix loop's own store (0081).
- Editing `LANES.md`.

## Surface delta

added: `test/tick-park.test.ts`

modified: `src/tick.ts`

## Size

S
