---
affects: [0011]
owner: the owner
expires: 0011
status: applied
---
# The cost clauses pause

The owner's word, 2026-12-01: "the price doesn't matter yet. let's do everything
but that - put it off."

## What the tree said

`plan/issues/0011-measure.md` asks for cost in four places:

- line 19: "`plan/measurements.md` records wall clock, per-phase time, cost from
  the ledger, and whether the checks caught anything"
- line 26: "the cost comes from the ledger, not from arithmetic in the prose"
- line 42, in the definition of done: "`plan/measurements.md` records wall
  clock, per-phase time, ledger cost, and whether a check caught anything."
- line 49, in the verification: "The cost in the file equals the ledger row for
  that run."

## What it says now

`plan/measurements.md` records wall clock, per-phase time, and whether a check
caught anything. Cost is neither recorded nor reconciled with the ledger, and
the file says why: the deferral, its owner, and what ends it.

The machinery exists and sits idle. `0023` landed on 2026-12-01, so a run's row
carries the usage its adapter reports, and `loom cost report` prices it. The pause touches the demand for
that evidence, and not the ability to produce it.

## What each issue does

Nothing. This amendment governs the cost clauses of `0011`, and the rest of the
brief stands as accepted.

When `0011` closes, this deferral ends by its own expiry, and the cost clauses
return in whichever lane measures a priced run.
