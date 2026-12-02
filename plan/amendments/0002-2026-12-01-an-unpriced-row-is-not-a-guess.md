---
affects: [0002]
owner: the owner
expires: 0011
status: applied
---
# An unpriced row is not a guess

`0001-2026-12-01-price-is-paused.md` pauses the demand for a price. This widens
that pause to the one place where the ledger refuses to write without one.

## What the tree said

`plan/issues/0002-cost-ledger.md`:

- line 36, in the mechanism: "Tier 6: a run with no rate for its kind is refused,
  not guessed"

That refusal is real. `src/cost.ts` throws `no rate for model_in for model X;
refusing to guess a price`, and `src/ledger.ts` rolls the row back. The first
real run of the loop met it: the model has no rate in `prices.ts`, so the run
succeeded, the ledger refused the row, and `loom cost report` showed no run at
all.

## What it says now

A run with no rate in force still refuses by default. When the deployment sets
`LOOM_ALLOW_UNPRICED=1`, the ledger writes the row instead: `usd_est_micro` is
zero and `rates_version` reads `unpriced`, so the row says no price reached it.
The ledger invents no price, remembers none, and spreads none from a neighbour:
zero plus a marker, which is the opposite of a guess.

The pause carries that marker, not a price. When this deferral ends, the
deployment stops setting the variable and the refusal returns unchanged.

## What each issue does

Nothing. This governs one clause of `0002`: the mechanism line at 36.
