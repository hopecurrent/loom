# One place for the money

Status: 2026-11-29. How every cost — tokens, sandbox seconds, cache, plans — ends
up in one table, with enough detail for accounting and little enough machinery to
keep.

## The rule

**One append-only table, one price file, one exporter.**

- `cost_events` lives in the same Durable Object SQLite as the sessions. A task's
  cost is a join, not a reconciliation exercise.
- Every row is in **integer micro-USD** (1e-6). No floats, no rounding drift, no
  "why is the invoice 4 cents off".
- Every row names **how it was priced**: `measured` (the API told us),
  `estimated` (we measured wall clock × a published rate), or `invoiced` (the
  provider finally billed it). Estimates become invoices without rewriting
  history — a second row, marked.
- Prices live in a **versioned file** (`prices.ts`), never in the code paths that
  record usage. A price change is a new version, and old rows keep the price they
  were recorded with.

## The row

```sql
CREATE TABLE cost_events (
  id            TEXT PRIMARY KEY,
  at            INTEGER NOT NULL,   -- unix ms
  session_id    TEXT,               -- null for monthly allocations
  task_id       TEXT,
  repo          TEXT,
  kind          TEXT NOT NULL,      -- 'usage' | 'allocation'
  category      TEXT NOT NULL,      -- 'compute' | 'model' | 'storage' | 'plan' | 'egress'
  provider      TEXT NOT NULL,      -- 'cloudflare' | 'anthropic' | 'github' | 'r2'
  sku           TEXT NOT NULL,      -- 'vcpu_second' | 'gib_second' | 'token_output' | ...
  qty           REAL NOT NULL,      -- seconds, tokens, GB, months
  unit          TEXT NOT NULL,
  price_micros  INTEGER NOT NULL,   -- per one unit, micro-USD
  amount_micros INTEGER NOT NULL,   -- qty * price, rounded once
  basis         TEXT NOT NULL,      -- 'measured' | 'estimated' | 'invoiced'
  ref           TEXT,               -- provider request id, check run, invoice line
  price_version TEXT NOT NULL
);
CREATE INDEX cost_by_session ON cost_events(session_id);
CREATE INDEX cost_by_at      ON cost_events(at);
```

## What emits what

| source | event | basis |
|---|---|---|
| sandbox start → stop | vcpu_second × vCPU, gib_second × GiB, gb_second × disk | **estimated** (wall clock × published rate; the platform does not bill per sandbox) |
| the model API response | `usage` in/out/cache tokens, per request | **measured** |
| R2 | GB-month for the bucket, and request counts if they matter | estimated → invoiced |
| GitHub | freed by a public repo; a private repo's Actions minutes and plan | estimated → invoiced |
| Worker/DO | the $5 plan, plus DO duration if a session runs long | allocated monthly |

Each event is written **at the moment it happens**, and each task carries a
running total. Nothing needs a nightly job to be correct; the nightly job only
exports.

## The reports, and nothing more

1. **Per task** — the line item you would put on an invoice: model, compute,
   cache. One row, four columns.
2. **Per session** — the afternoon's cost, split by category, with trees and
   tasks beside it, so `$/tree` is a real number.
3. **Per month** — a CSV in R2 (`costs/2026-11.csv`) with the full event table and
   a summary by `category` and `provider`, for the accountant and for
   reconciliation against invoices.
4. **Variance** — estimated vs invoiced, one number per provider per month. If it
   is not within a few percent, the estimate is wrong and the price file gets
   fixed.

No dashboards, no third-party cost platform, no time-series database. A month of
400 tasks is 5,000–10,000 rows: a table a phone can open.

## Why not just read the provider cards

Because the provider bills **the account**, and the questions are per **task**,
per **session**, per **repo**. Cloudflare will tell you the month's container
spend; it will not tell you that task 14 cost $0.19 and that 60% of it was
tokens. The ledger exists to answer the small questions the invoice cannot.

## The one number to watch

`$/tree` (infrastructure) and `$/task` (with tokens). If `$/tree` moves without a
change in task shape, something is emitting twice or a price drifted. That is the
whole audit: two ratios and a variance.
