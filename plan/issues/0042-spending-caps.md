---
id: 0042-spending-caps
blocked-by: [0034-cancel-a-job]
budget: 3
touches: [src/worker.ts, src/runner.ts, src/ledger.ts, deploy/agent.sh, test/caps.test.ts, README.md, GETTING-STARTED.md, LANES.md]
brief: plan/issues/0042-spending-caps.md
resolves: [runtime-unattended-run-conditions, runtime-config-from-environment]
size: M
---
# Spending caps for a run, a day, and the models allowed

Amended: 0005-2026-12-03-no-large-issues.md—split into 0050 to 0053; this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

Loom records what a run cost and stops nothing. On 3 Dec a worker ran with the
wrong model and the owner's own key, and it used up the month's credits: "i had
the wrong model selected for a worker last night and 'ruined everything' today
because i ran out of credits" (the owner, 3 Dec). The spec's rule
`runtime-unattended-run-conditions` asks for a cap on spend.

## Seam

The deployment and the worker. The deployment states three limits; the worker
refuses to pass them.

## What to build

- Three settings, each required. A worker with one unset refuses to start,
  exit 2, and names it:
  - `LOOM_MODELS_ALLOWED`, a comma-separated list of model ids
  - `LOOM_RUN_CAP_USD`, the most one run may cost
  - `LOOM_DAY_CAP_USD`, the most all runs may cost in one UTC day
- `loom worker check` refuses a model outside the list, and a model with no
  rate in the rates table. A model loom cannot price cannot have a cap.
- Before each claim, the worker sums the ledger's rows for the current UTC day.
  At or over the day cap it claims nothing, prints `day cap reached`, and exits
  3. `--loop` waits for the next day instead of exiting.
- During a run, at each hold, the runner prices the lines in the run's usage
  file with the rates table. Over the run cap, it stops the agent with 0034's
  stop, reports `failed` with the reason `over-budget`, and writes the ledger
  row. An over-budget run queues no fix task.
- `deploy/agent.sh`, a reference agent script that appends one usage line per
  model reply while the run goes on, so the cap can act before the run ends.

## Invariants

1. No run starts on a model outside the list. (Tier 6: a preflight test.)
2. No run starts after the day's cap. (Tier 6: a test fills the ledger.)
3. A run stops within one hold interval of passing its cap. (Tier 6: a test
   with a fake agent that appends usage lines and then sleeps.)
4. An unset limit refuses the worker. (Tier 6: three cases.)

## Definition of done

`./checks` exits 0. `test/caps.test.ts` passes, and each case fails on the base.

## Verification

```sh
./checks
node --test test/caps.test.ts
./bin/loom issue check plan/issues/0042-spending-caps.md
```

## Non-goals

- A limit at the provider. The owner sets a credit limit on the worker's key at
  OpenRouter; that limit holds even when loom has a fault, and loom's caps do
  not replace it.
- A cap per weaver or per issue.
- A cap on the lander's checks, which spend no tokens.

## Surface delta

added: `LOOM_MODELS_ALLOWED`, `LOOM_RUN_CAP_USD`, `LOOM_DAY_CAP_USD`, the outcome reason `over-budget`, `deploy/agent.sh`, `test/caps.test.ts`

modified: `src/worker.ts`, `src/runner.ts`, `src/ledger.ts`, `README.md`, `GETTING-STARTED.md`, `LANES.md`

## Size

M
