---
id: 0029-the-ledger-meets-the-bill
priority: 84
blocked-by: []
touches: [src/cost.ts, src/ledger.ts, src/main.ts, test/cost.test.ts]
brief: plan/issues/0029-the-ledger-meets-the-bill.md
---
# The ledger meets the bill

Epic: `plan/goal.md`. The ledger has an estimate and OpenRouter has the bill. On
2026-12-01 the key said $1.97 and the ledger said $0.36, and only a person
reading both knew. The schema already has `reconciliations` for this.

## Seam

the ledger's estimate for a period ↔ the provider's statement for the same period

## What to build

- `loom cost reconcile --month=YYYY-MM --key=<hash> [--file=PATH]`: read one
  provider statement (a JSON file with `usage` for a period), write it into
  `reconciliations` beside the estimate the ledger already holds, and print the
  two numbers and the difference.
- the provider is not named in `src/`: the command takes a file and a key hash,
  so any statement compares. A fetch from an API belongs to
  the deployment, not to the ledger.
- refuse when the month has no runs: a reconciliation of nothing is a typo.

## Invariants

1. One row per month and key; a second reconcile of the same pair replaces the
   numbers, because a statement can be re-read.
2. The estimate stays put. This writes the actual beside it and changes no run.
3. The command prints the difference as a number and does not describe it.

## Mechanism, by tier

- Tier 3, the command, the row, and the arithmetic
- Tier 5, the month's two numbers side by side for one key
- Tier 6, a month with no runs refuses

## Steps

1. `src/cost.ts`: parse a statement, sum it, compare with the ledger's month.
2. `src/ledger.ts`: the `reconciliations` write.
3. `src/main.ts` and `test/cost.test.ts`.

## Definition of done

`loom cost reconcile --month=2026-12 --key=X --file=Y` writes one row with the
estimate, the actual, and the difference, and prints them.
A second run with a different file replaces the row.
A month with no runs exits non-zero and names the month.

## Verification

```sh
./bin/loom cost reconcile --month=2026-12 --key=ea55c73f --file=/tmp/keys.json
sqlite3 -header var/loom.db "select * from reconciliations"
node --test test/cost.test.ts
```

## Non-goals

- calling a provider API from loom
- attributing spend to a session, a repo, or a character
- changing an estimate to match a bill
- reconciliation of a period the ledger did not record

## Surface delta

changed: `src/cost.ts`, `src/ledger.ts`, `src/main.ts`, `test/cost.test.ts`

## Size

S
