# Cost ledger: one table, one CSV, one endpoint

Status: 2026-11-29. The answer to "track costs everywhere, in one place, for
accounting". Deliberately the smallest thing that is still true.

## The shape

```
runner / agent wrapper ──write──▶ runs table (DO SQLite) ──monthly──▶ R2 costs/YYYY-MM.csv
                                        │
                                        ▼
                                  GET /costs?month=
```

Three tables, one endpoint, one file per month. No BI tool, no exporter daemon,
no spreadsheet pipeline.

## Tables

```sql
-- prices are data, not code: a price change is a row
rates(         effective_from TEXT, kind TEXT, model TEXT, unit TEXT, usd REAL )
--   kind: container_cpu_vcpu_s | container_mem_gib_s | container_disk_gb_s
--        | model_in | model_out | model_cached | model_write

-- one row per agent run; written by whoever spends the money
runs(          run_id TEXT PRIMARY KEY, session_id TEXT, issue INTEGER, repo TEXT,
               project TEXT,                         -- loom | any project
               kind TEXT,                            -- design | task | fix | check
               started_at TEXT, ended_at TEXT,
               vcpu REAL, mib INTEGER, disk_mb INTEGER, sandbox_ms INTEGER,
               cpu_ms INTEGER,                       -- active CPU if the platform reports it
               model TEXT, tokens_in INTEGER, tokens_out INTEGER,
               tokens_cached INTEGER, tokens_cache_write INTEGER,
               usd_est REAL, usd_actual REAL, invoice_month TEXT )

-- one row per session, so a month can be read at the session level
sessions(      session_id TEXT PRIMARY KEY, started_at TEXT, ended_at TEXT,
               issues INTEGER, usd_est REAL )

-- the provider invoice, typed in once a month
reconciliations( month TEXT, provider TEXT, usd_actual REAL, note TEXT )
```

## Scope: everything, from now on

`project` is `loom` or any project; `kind` is `design`, `task`, `fix` or `check`.
A local run has no infrastructure cost. **The row is still written**, with the
token cost and a zero for compute, because the question "what did this month
cost" must include the design hour on someone's laptop as much as the sandbox
minutes.

## Rules

- **The spender writes the row.** The sandbox launcher writes container usage; the
  agent wrapper writes token usage from the API's `usage` field. Nothing is
  inferred from a log after the fact; a ledger rebuilt from logs is a story.
- **Estimate, then reconcile.** `usd_est` is computed at write time from `rates`
  and the measured time; `usd_actual` is filled by the monthly reconciliation
  against the provider invoice. The endpoint shows both, labelled.
- **CPU is the honest gap.** Container CPU is billed on active use; if the platform
  does not report CPU-seconds, record wall clock and the provisioned shape and
  mark the row `estimate`. Do not pretend otherwise.
- **One file per month, append-only.** `costs/YYYY-MM.csv` in R2, written when a
  session closes and idempotently on close again. Accounting reads one file; the
  schema is a header row.
- **No cost without a run.** Every model call from a worker carries the `run_id`
  as a header; the gate, the fix loop and the design agent each get their own
  run kind, so "where did the month go" has an answer by kind, session and issue.

## The endpoint

```
GET /costs?month=2026-11
{
  "month": "2026-11",
  "usd_est": 214.83, "usd_actual": 208.12, "reconciled": true,
  "by_kind":   { "container_cpu": 58.1, "container_mem": 29.4, "disk": 1.2,
                 "model_in": 41.0, "model_out": 82.9 },
  "by_session": [ { "session": "s-…", "issues": 25, "usd_est": 13.4 } ],
  "by_issue":   [ { "issue": 412, "trees": 2, "usd_est": 0.71 } ]
}
```

That is also the MCP tool a voice assistant asks: *"what did today cost?"*

## Why not something else

- **OpenCost / Kubecost.** For Kubernetes; there is no cluster.
- **Provider dashboards.** Three of them, no per-issue split, no session split.
- **A spreadsheet.** It becomes a second source of truth the day someone edits it.
- **Per-request provider APIs.** Some providers do not expose per-instance usage;
  measuring our own wall clock is more reliable than polling a billing API.

## What this buys

- **Accounting.** One CSV per month, with estimates, and the reconciled actual.
- **Decisions.** Cost per task, per session, per model, enough to tell a
  queue-bound month from a model-bound one.
- **Alarms.** A session whose cost exceeds its estimate by 3x is a bug, and the
  ledger is where it is visible before the invoice.
