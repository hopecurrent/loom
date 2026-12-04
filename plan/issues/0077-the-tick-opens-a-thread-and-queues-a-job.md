---
id: 0077-the-tick-opens-a-thread-and-queues-a-job
blocked-by: [0065-the-tick-reads-and-prints]
budget: 1
touches: [src/tick.ts, test/tick-open.test.ts]
brief: plan/issues/0077-the-tick-opens-a-thread-and-queues-a-job.md
resolves: []
approved: 2026-12-04
size: S
---
# The tick opens a thread and queues a job

Amended: 0010-2026-12-04-a-blocked-issue-waits-for-the-land.md—the blocked-issue case moves to 0067, where a land exists

Accepted by the owner, 2026-12-04, who asked for smaller issues that run side by side. Written by the principal.

Amendment `0008-2026-12-04-smaller-and-side-by-side.md` split a larger issue into this one and its neighbours.

The tick prints what `decide` returns and applies nothing (0065). This issue makes it apply two kinds of action.

## Seam

The timer and loom.

## What to build

- The tick applies `open-thread` and `enqueue`, in the order `decide` returned them.
- Each action runs in its own transaction, and the thread's transition (0046)
  commits with it.
- An `enqueue` names the thread's input commit and model (0062, 0063). A next
  attempt takes its task text from `fixTaskText`.
- Every other kind of action still prints only.

## Definition of done

`./checks` exits 0. `test/tick-open.test.ts` uses a temporary repository. An approved issue becomes a thread on the first tick and a job on the second. A tick stopped after the `open-thread` leaves a state the next tick completes. Each case fails on the base.

## Verification

```sh
./checks
node --test test/tick-open.test.ts
./bin/loom issue check plan/issues/0077-the-tick-opens-a-thread-and-queues-a-job.md
```

## Non-goals

- A blocked issue that starts after its blocker lands (0067).
- `cancel`, `reap`, `park`, and `notify` (0078, 0079).
- Landing (0067).
- Editing `LANES.md`.

## Surface delta

added: `test/tick-open.test.ts`

modified: `src/tick.ts`

## Size

S
