---
id: 0057-decide-intent-and-value
blocked-by: [0056-decide-the-view-and-the-actions]
budget: 1
touches: [src/core/decide.ts, test/decide.test.ts]
brief: plan/issues/0057-decide-intent-and-value.md
resolves: [runtime-unattended-run-conditions]
approved: 2026-12-03
size: S
---
# Decide opens a thread and starts it when its blockers land

Accepted by the owner, 2026-12-03. Written by the principal.

The canonization loop (`spec/docs/15`) lists the signals that decide what happens to a piece of work. `decide` answers each one, in `src/core`, with no clock, no store, and no git.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The core and the tick.

## What to build

- An approved issue with no thread gives `open-thread`.
- A thread whose blockers have all landed, and that has no live attempt, gives
  `enqueue`.
- A thread with a blocker that has not landed gives no action.
- An issue file whose commit differs from the thread's input commit gives
  `cancel` for the live attempt, then `enqueue` from the new commit.

## Invariants

1. A thread never has two live attempts. (Tier 4: a `fast-check` property that applies the actions and calls `decide` again.)
2. No `enqueue` without an approved issue. (Tier 4: the same property.)

## Definition of done

`./checks` exits 0. `test/decide.test.ts` gains one example test per bullet and the properties below. Each new test fails on the base.

## Verification

```sh
./checks
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0057-decide-intent-and-value.md
```

## Non-goals

- Any signal this issue does not name.
- Applying an action (0065 to 0067).
- Editing `LANES.md`.

## Surface delta

modified: `src/core/decide.ts`, `test/decide.test.ts`

## Size

S
