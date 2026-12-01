---
id: 0023-the-row-carries-what-it-cost
priority: 85
blocked-by: []
touches: [src/runner.ts, test/runner.test.ts, AGENTS.md]
brief: plan/issues/0023-the-row-carries-what-it-cost.md
---
# The row carries what the run cost

Epic: `plan/goal.md`. `0011` measures a real run and reads its cost from the
ledger. The ledger row exists, and it prices at zero: `src/runner.ts` writes
`model: null` with every token count `0`, and `Ledger.addRun` refuses a second
row for the same run id, so nothing can correct it afterwards.

## Seam

the child the runner spawns → the one ledger row that records what it cost

## What to build

- the run's result carries an optional `usage`: the model it saw, and four
  counts. The party that ran the agent fills it, and loom reads it into the one
  row it writes
- in local mode that party is the child-process adapter in `src/runner.ts`. Its
  convention stays private to the adapter: a path in the child's environment,
  created empty before the child starts and removed when a retry starts, holding
  one JSON object per line in the shape `pi --json` emits
- an absent or empty report writes the row loom writes today, plus one line in
  `var/log/<id>.log`: `loom: usage: the child reported none`, so a zero row
  reads as "nobody reported", not as "the run was free"
- `deploy/run-job.sh` posts the same field with the result once the HTTP door
  exists. This item does not build the door, and the local adapter's convention
  does not become the door's
- `AGENTS.md` gains the two rules this depends on; the item keeps to them

## Invariants

1. One row, written once. The run id stays `<job>#<fence>` and a second write is
   still refused; usage arrives before the row, never as an amendment.
2. Loom learns nothing about the harness. It reads a `usage` the party that ran
   the agent reports, and it never parses a transcript, names a model it did not
   receive, or knows what command the child was.
3. A child that reports no usage still gets its row, and the log says why the
   numbers are zero.
4. The runner sums the counts it receives. It never estimates them from elapsed
   time or log size.
5. The runner records what it receives and prices nothing. The rates table
   prices.

## Mechanism, by tier

- Tier 3, the result field, the sum, and the one row
- Tier 5, `./bin/loom cost report` shows a real run's dollars, not zero
- Tier 6, a planted usage file with known numbers produces a row with exactly
  those numbers, and a price from the rates table

## Steps

1. `src/runner.ts`: the variable, the file's lifetime, the sum, the log line.
2. `test/runner.test.ts`: a fake `AGENT_CMD` that writes a usage file, and the
   row it produces; and a fake that writes none.
3. `AGENTS.md`: one line on the runner row.

## Definition of done

A run whose child writes two usage lines produces one row whose token counts are
the sum and whose model is the one the file named.
A run whose child writes no usage produces one row with zero counts and a log
line that says the child reported none.
`./bin/loom cost report` prices that row from the rates table, and needs no second
row or edit.

## Verification

```sh
node --test test/runner.test.ts
./bin/loom cost report --month=<the month of the test run>
```

## Non-goals

- the HTTP door, or a broker endpoint that accepts a result
- a second row, or an update to a row already written
- reading token counts out of a log or a transcript
- a provider API call to reconcile usage
- pricing a model the rates table does not hold

## Surface delta

changed: `src/runner.ts`, `test/runner.test.ts`, `AGENTS.md`

## Size

M
