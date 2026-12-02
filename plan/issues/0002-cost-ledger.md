---
id: 0002-cost-ledger
priority: 20
blocked-by: [0001]
touches: [src/prices.ts, src/ledger.ts, src/cost.ts, src/main.ts, test/]
brief: plan/issues/0002-cost-ledger.md
---
`0002-2026-12-01-an-unpriced-row-is-not-a-guess.md` widens the price pause to
the ledger's refusal: an unpriced row, marked, when the deployment asks.

# Task: Cost ledger, from the first dollar

Epic: `plan/goal.md`. One table for every dollar spent, written by the code that spends it, with a report, and a monthly CSV. The ledger measures everything from now on, loom and a real repository alike (`plan/costs.md`).

## Seam

the boundary between work and money: every spend writes a row

## What to build

- `src/prices.ts` holds the rates as integer micro-USD per unit, with a version and a source date
- SQLite at `var/loom.db` has `rates`, `runs`, `sessions`, `reconciliations`
- `run.project` is `loom` or any project; `run.kind` is `design`, `task`, `fix` or `check`
- `loom cost add` writes a row from measured quantities; `loom cost report --month=YYYY-MM` totals by project, kind, session and issue
- `loom cost export --month=YYYY-MM` writes `var/costs/YYYY-MM.csv` idempotently
- a test asserts an exact micro-USD total from three synthetic runs

## Invariants

1. a row is written by the spender, never inferred from a log
2. money is integer micro-USD; rounding happens once, at the row
3. a repeated export writes the same bytes

## Mechanism, by tier

- Tier 3: the schema is one file; `rates`, `runs`, `sessions`, `reconciliations`
- Tier 4 is a property. No quantity produces a negative or fractional micro-USD
- Tier 5: exact totals from three synthetic runs; export twice, same rows
- Tier 6: a run with no rate for its kind is refused, not guessed

## Steps

1. the schema and the price file
2. the computation and the insert
3. report and monthly CSV

## Definition of done

`var/loom.db` has `rates`, `runs`, `sessions` and `reconciliations`.
`loom cost add` writes one row from measured quantities.
`loom cost report --month` totals by project, kind, session, and issue.
`loom cost export --month` writes the same bytes every time.

## Verification

`node --test test/prices.test.ts test/ledger.test.ts test/cost.test.ts` passes.
Three synthetic runs total an exact micro-USD number.
Two exports of one month produce byte-identical files.

## Non-goals

- a price inferred from a token estimate no provider reported
- a dashboard
- a second ledger

## Surface delta

new: `src/prices.ts`, `src/ledger.ts`, `src/cost.ts`, tests
changed: `src/main.ts`, `src/schema.sql`

## Size

M
