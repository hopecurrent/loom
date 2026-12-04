---
id: 0059-decide-liveness-and-runner
blocked-by: [0058-decide-budget-and-cost]
budget: 1
touches: [src/core/decide.ts, test/decide.test.ts]
brief: plan/issues/0059-decide-liveness-and-runner.md
resolves: [runtime-unattended-run-conditions]
approved: 2026-12-03
size: S
---
# Decide reaps a dead lease and parks a run that cannot work

Accepted by the owner, 2026-12-03. Written by the principal.

The canonization loop (`spec/docs/15`) lists the signals that decide what happens to a piece of work. `decide` answers each one, in `src/core`, with no clock, no store, and no git.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The core and the tick.

## What to build

- A lease past its deadline gives `reap`.
- An attempt that failed with the reason `configuration` or `over-budget`
  gives `park`, and no retry.

## Definition of done

`./checks` exits 0. `test/decide.test.ts` gains one example test per bullet. Each new test fails on the base.

## Verification

```sh
./checks
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0059-decide-liveness-and-runner.md
```

## Non-goals

- Any signal this issue does not name.
- Applying an action (0065 to 0067).
- Editing `LANES.md`.

## Surface delta

modified: `src/core/decide.ts`, `test/decide.test.ts`

## Size

S
