---
id: 0027-a-priced-run
priority: 87
blocked-by: []
touches: [plan/measurements.md, src/prices.ts]
brief: plan/issues/0027-a-priced-run.md
---
# A priced run

Epic: `plan/goal.md`. The price pause is over: `0001` and `0002` are history, and
`0011` asks again for cost from the ledger. The ledger has rows for two runs, and
both read `rates_version = unpriced`, because the model the deployment reported
carried no rate.

## Seam

the ledger's rates table ↔ the model the deployment says it ran

## What to build

- one run of `plan/issues/0028-a-configuration-error-is-not-a-failure.md`
  with an identity and no unpriced allowance: `LOOM_GIT_IDENTITY`, and not
  `LOOM_ALLOW_UNPRICED`. Its row must carry a price.
- the deployment reports `responseModel`, so the row names the model that
  answered rather than the alias the deployment requested.
- when that model has no rate in `src/prices.ts`, add one row from
  `references/anthropic-api-pricing-2026-11-29.txt`: the date the page carries,
  the four unit prices, the source. A model with no published price keeps the
  refusal, and this brief then records the refusal instead of guessing.
- `plan/measurements.md` gains its cost part: the ledger's `usd_est_micro` for
  that run, the model, the tokens, and the sentence that the number is the row's.

## Invariants

1. The cost in `plan/measurements.md` equals the ledger row for that run.
2. Nobody invents a rate. A missing price refuses the row, as `0002` says.
3. The run's home stays per run and empty (`0020`).
4. The second run of the task stays the comparison it already is.

## Mechanism, by tier

- Tier 3, a rates row with a source date, and a row that prices
- Tier 5, `loom cost report` on this desk shows what the run cost
- Tier 6, a model with no rate still refuses the row, and the log says which

## Steps

1. Run the task once, priced.
2. Read the ledger row and the report.
3. Write the cost part of `plan/measurements.md`.

## Definition of done

One run's row in `var/loom.db` carries a non-zero `usd_est_micro` and a
`rates_version` that names the rates in force.
`loom cost report` totals that run.
`plan/measurements.md` states the cost, the model, the tokens, and that the
number is the ledger's.
A model with no published price still refuses, and this brief says so if that
turns out to be the case.

## Verification

```sh
LOOM_GIT_IDENTITY="flax <flax@bots.noreply.github.com>" \
  AGENT_CMD=$PWD/var/agent.sh ./bin/loom run --worker=desk
./bin/loom cost report
sqlite3 -header var/loom.db "select run_id, model, usd_est_micro, rates_version from runs"
```

## Non-goals

- a second machine or a hosted runner
- reconciling against a provider invoice
- pricing the compute of a run on this desk, which has none
- a rate for a model nobody ran

## Surface delta

changed: `plan/measurements.md`, `src/prices.ts`

## Size

S
