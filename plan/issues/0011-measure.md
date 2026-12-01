---
id: 0011-measure
priority: 100
blocked-by: [0006, 0007]
touches: [plan/measurements.md]
brief: plan/issues/0011-measure.md
---
`0001-2026-12-01-price-is-paused.md` pauses the cost clauses until `0011` closes.

# Task: Measure the real repository

Epic: `plan/goal.md`. Run a real task on the real repository, land it, and write down what it cost and how long it took. This is the sanity check before any more building.

## Seam

the loop against a real repository

## What to build

- one real task on a real repository runs through claim → run → land
- `plan/measurements.md` records wall clock, per-phase time, cost from the ledger, and whether the checks caught anything
- the second run of the same task is faster (cache or warm worktree) or the reason is recorded
- a short verdict: is the local loop fast enough to build loom with

## Invariants

1. the measurement is reproducible from the commands recorded
2. the cost comes from the ledger, not from arithmetic in the prose

## Mechanism, by tier

- Tier 5: one real task on a real repository, claim to land
- Tier 6: a second run must be faster, or say why not

## Steps

1. run one task
2. record time and cost
3. write the verdict

## Definition of done

One real task runs claim, run, and land on a real repository.
`plan/measurements.md` records wall clock, per-phase time, ledger cost, and whether a check caught anything.
A second run is faster, or the measurement states the reason.
A verdict says whether the loop is fast enough to build loom with.

## Verification

The commands in `plan/measurements.md` reproduce the run.
The cost in the file equals the ledger row for that run.

## Non-goals

- a benchmark suite
- a second machine
- a cost estimate taken from a log

## Surface delta

new: `plan/measurements.md`

## Size

S
