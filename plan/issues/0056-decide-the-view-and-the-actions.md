---
id: 0056-decide-the-view-and-the-actions
blocked-by: []
budget: 1
touches: [src/core/decide.ts, src/core/index.ts, test/decide.test.ts, DESIGN.md]
brief: plan/issues/0056-decide-the-view-and-the-actions.md
resolves: []
approved: 2026-12-03
size: S
---
# Decide takes a view and returns actions

Accepted by the owner, 2026-12-03. Written by the principal.

The canonization loop (`spec/docs/15`) lists the signals that decide what happens to a piece of work. `decide` answers each one, in `src/core`, with no clock, no store, and no git.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The core and the tick.

## What to build

- `src/core/decide.ts` exports the `View` type. It holds the approved issues,
  the threads (0046), the jobs and leases, the target's `main` commit, the
  day's spend, the day's cap, and the allowed models.
- It exports the `Action` type, with the kinds `open-thread`, `enqueue`,
  `cancel`, `reap`, `land`, `park`, `remove-worktree`, and `notify`. Each
  carries the ids it needs and a one-line reason.
- It exports `decide(view, now)`, which returns no actions yet.
- `test/decide.test.ts` holds a small model of the stores and a function that
  applies an action to a view. Later issues reuse both.
- `DESIGN.md` names the function and says that the tick makes no decision.

## Invariants

1. Two calls with the same view return the same actions. (Tier 4: a `fast-check` property over generated views.)

## Definition of done

`./checks` exits 0. `test/decide.test.ts` passes, with the property below. The file holds the seed and the number of runs.

## Verification

```sh
./checks
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0056-decide-the-view-and-the-actions.md
```

## Non-goals

- Any signal. 0057 to 0061 add them.
- Editing `LANES.md`.

## Surface delta

added: `src/core/decide.ts`, `test/decide.test.ts`

modified: `src/core/index.ts`, `DESIGN.md`

## Size

S
