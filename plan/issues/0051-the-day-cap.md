---
id: 0051-the-day-cap
blocked-by: [0050-the-allowed-models]
budget: 1
touches: [src/worker.ts, src/ledger.ts, test/day-cap.test.ts, README.md]
brief: plan/issues/0051-the-day-cap.md
resolves: [runtime-unattended-run-conditions]
approved: 2026-12-03
size: S
---
# A worker claims nothing after the day's cap

Accepted by the owner, 2026-12-03. Written by the principal.

On 3 Dec a worker ran the wrong model and used up the month's credits. Loom records what a run cost and stops nothing.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The deployment and the worker.

## What to build

- `LOOM_DAY_CAP_USD` is the most all runs may cost in one UTC day. A worker
  with the variable unset refuses to start, exits 2, and names the variable.
- Before each claim, the worker sums the ledger's rows for the current UTC day.
- At or over the cap, the worker claims nothing, prints `day cap reached`, and
  exits 3.
- With `--loop`, the worker waits for the next UTC day.

## Definition of done

`./checks` exits 0. `test/day-cap.test.ts` fills a ledger and holds one case per bullet. Each fails on the base.

## Verification

```sh
./checks
node --test test/day-cap.test.ts
./bin/loom issue check plan/issues/0051-the-day-cap.md
```

## Non-goals

- The run's cap (0053).
- A cap for each issue. The thread's budget holds that (0058).
- Editing `LANES.md`.

## Surface delta

added: `LOOM_DAY_CAP_USD`, the exit status 3, `test/day-cap.test.ts`

modified: `src/worker.ts`, `src/ledger.ts`, `README.md`

## Size

S
