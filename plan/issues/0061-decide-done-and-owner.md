---
id: 0061-decide-done-and-owner
blocked-by: [0060-decide-gate-canon-and-evidence]
budget: 1
touches: [src/core/decide.ts, test/decide.test.ts]
brief: plan/issues/0061-decide-done-and-owner.md
resolves: [runtime-unattended-run-conditions]
approved: 2026-12-03
size: S
---
# Decide lands the oldest candidate and cleans up after it

Accepted by the owner, 2026-12-03. Written by the principal.

The canonization loop (`spec/docs/15`) lists the signals that decide what happens to a piece of work. `decide` answers each one, in `src/core`, with no clock, no store, and no git.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The core and the tick.

## What to build

- A `candidate` thread whose head the gate has not tried on this `main` gives
  `land`. One call returns at most one `land`, for the oldest candidate.
- A `landed` thread that still has a worktree gives `remove-worktree`.
- A thread whose issue has lost its approval gives `cancel`, and `park` with
  that reason.

## Invariants

1. An issue lands at most once. (Tier 4: a `fast-check` property.)
2. After the tick applies the returned actions, `decide` returns no further action for the same cause. (Tier 4: the same property.)

## Definition of done

`./checks` exits 0. `test/decide.test.ts` gains one example test per bullet and the properties below. Each new test fails on the base.

## Verification

```sh
./checks
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0061-decide-done-and-owner.md
```

## Non-goals

- Any signal this issue does not name.
- Applying an action (0065 to 0067).
- Editing `LANES.md`.

## Surface delta

modified: `src/core/decide.ts`, `test/decide.test.ts`

## Size

S
