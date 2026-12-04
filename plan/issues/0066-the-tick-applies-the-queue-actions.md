---
id: 0066-the-tick-applies-the-queue-actions
blocked-by: [0065-the-tick-reads-and-prints]
budget: 1
touches: [src/tick.ts, test/tick.test.ts, test/tick-queue.test.ts]
brief: plan/issues/0066-the-tick-applies-the-queue-actions.md
resolves: [LEASE-reap]
size: M
---
# The tick applies the actions that touch the queue

Amended: 0008-2026-12-04-smaller-and-side-by-side.md—split into 0077 to 0079; this issue does not run


A weaver today is one long command that polls a batch and exits. Loom must also run where no process lives for long. A timer outside loom calls one command, and that command does one pass.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The timer and loom.

## What to build

- The tick applies `open-thread`, `enqueue`, `cancel`, `reap`, `park`, and
  `notify`, in the order `decide` returned them.
- Each action runs in its own transaction, and the thread's transition (0046)
  commits with it.
- An `enqueue` names the thread's input commit and model (0062, 0063). A next
  attempt takes its task text from `fixTaskText`.
- `notify` calls `NOTIFY_CMD` as the weaver does today.
- `land` and `remove-worktree` still print only.

## Invariants

1. A tick that dies after any action loses no work. (Tier 6: the test that stops the tick.)
2. The tick adds no decision of its own. (Tier 6: a fake `decide` that returns no action leaves the stores' bytes unchanged.)

## Definition of done

`./checks` exits 0. `test/tick-queue.test.ts` uses a fake worker between ticks. An approved issue becomes a thread and then a job. A blocked issue starts only after its blocker lands. A tick stopped after each action leaves a state the next tick completes. Each fails on the base.

## Verification

```sh
./checks
node --test test/tick-queue.test.ts
./bin/loom issue check plan/issues/0066-the-tick-applies-the-queue-actions.md
```

## Non-goals

- Landing (0067).
- Removing the fix loop's own store (0068).
- Editing `LANES.md`.

## Surface delta

added: `test/tick-queue.test.ts`

modified: `src/tick.ts`, `test/tick.test.ts`

## Size

M
