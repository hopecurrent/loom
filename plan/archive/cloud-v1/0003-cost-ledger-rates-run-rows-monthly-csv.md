# 0003. Cost ledger: rates, run rows, monthly CSV

Phase: 1 — foundations · depends on: 0002 · size: M

## Goal

Every dollar spent is written by the code that spends it, into one table, and
exported once a month to one CSV. Accounting reads the CSV; the dashboard reads
the table. Design in `plan/costs.md`.

## Definition of done

- [ ] a `rates` table keyed by `effective_from` holds container and model prices
- [ ] a `runs` table holds one row per agent run, written by the runner and the agent wrapper, never inferred from logs
- [ ] `GET /costs?month=YYYY-MM` returns totals by session, issue, model and kind, and estimates are marked as estimates
- [ ] a session close appends that month's rows to `costs/YYYY-MM.csv` in R2, idempotently
- [ ] one reconciliation row per month records the provider invoice total beside the estimate

## Verification

a test writes three synthetic runs with known shapes and asserts the exact USD total; a second test asserts that a repeated export does not duplicate rows

## Non-goals

no BI tool, no dashboard, no per-second provider API polling

## Surface delta

new: `src/ledger.ts`, `src/costs.ts`, `GET /costs`, `R2` binding
