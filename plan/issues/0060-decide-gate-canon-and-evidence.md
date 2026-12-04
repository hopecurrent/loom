---
id: 0060-decide-gate-canon-and-evidence
blocked-by: [0059-decide-liveness-and-runner]
budget: 1
touches: [src/core/decide.ts, test/decide.test.ts]
brief: plan/issues/0060-decide-gate-canon-and-evidence.md
resolves: [runtime-unattended-run-conditions]
approved: 2026-12-03
size: S
---
# Decide retries a refused land and parks a green run with no candidate

Accepted by the owner, 2026-12-03. Written by the principal.

The canonization loop (`spec/docs/15`) lists the signals that decide what happens to a piece of work. `decide` answers each one, in `src/core`, with no clock, no store, and no git.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The core and the tick.

## What to build

- A land that the gate refused for `checks-failed` or `policy` gives `enqueue`
  for the next attempt, and the action carries the refusal.
- A land that the gate refused for a conflict gives `enqueue` for the next
  attempt, and the action names the files.
- An attempt that ended `succeeded` and names no candidate gives `park`.

## Definition of done

`./checks` exits 0. `test/decide.test.ts` gains one example test per bullet. Each new test fails on the base.

## Verification

```sh
./checks
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0060-decide-gate-canon-and-evidence.md
```

## Non-goals

- Any signal this issue does not name.
- Applying an action (0065 to 0067).
- Editing `LANES.md`.

## Surface delta

modified: `src/core/decide.ts`, `test/decide.test.ts`

## Size

S
