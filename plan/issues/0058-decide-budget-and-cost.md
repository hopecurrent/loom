---
id: 0058-decide-budget-and-cost
blocked-by: [0057-decide-intent-and-value]
budget: 1
touches: [src/core/decide.ts, test/decide.test.ts]
brief: plan/issues/0058-decide-budget-and-cost.md
resolves: [runtime-unattended-run-conditions]
approved: 2026-12-03
size: S
---
# Decide parks at the budget and starts no run at the day's cap

Accepted by the owner, 2026-12-03. Written by the principal.

The canonization loop (`spec/docs/15`) lists the signals that decide what happens to a piece of work. `decide` answers each one, in `src/core`, with no clock, no store, and no git.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The core and the tick.

## What to build

- A thread whose spend or attempts reached its budget gives `park`, with the
  number in the reason.
- When the day's spend has reached the day's cap, `decide` returns no
  `enqueue`.
- An `enqueue` never names a model outside the allowed list.

## Invariants

1. A thread's attempts and spend never pass its budget. (Tier 4: a `fast-check` property.)
2. No `enqueue` once the day's spend has reached the cap. (Tier 4: the same property.)

## Definition of done

`./checks` exits 0. `test/decide.test.ts` gains one example test per bullet and the properties below. Each new test fails on the base.

## Verification

```sh
./checks
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0058-decide-budget-and-cost.md
```

## Non-goals

- Any signal this issue does not name.
- Applying an action (0065 to 0067).
- Editing `LANES.md`.

## Surface delta

modified: `src/core/decide.ts`, `test/decide.test.ts`

## Size

S
