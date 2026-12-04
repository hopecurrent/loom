---
id: 0053-the-run-cap
blocked-by: [0076-the-agent-script-reports-each-reply]
budget: 1
touches: [src/runner.ts, src/worker.ts, src/fix.ts, test/run-cap.test.ts, README.md]
brief: plan/issues/0053-the-run-cap.md
resolves: [runtime-unattended-run-conditions, runtime-stop-stops-everything]
approved: 2026-12-03
size: S
---
# A run stops when it passes its cap

Amended: 0007-2026-12-04-the-runner-already-reads-a-stopped-run.md—waits on 0076, and no longer on 0052

Accepted by the owner, 2026-12-03. Written by the principal.

On 3 Dec one run spent $0.49 in ten minutes and had not finished. A person
stopped it. Loom had no rule that would.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The runner and the run it holds.

## What to build

- `LOOM_RUN_CAP_USD` is the most one run may cost. A worker with the variable
  unset refuses to start, exits 2, and names the variable.
- At each hold, the runner prices the run's usage file (0052).
- Over the cap, the runner stops the agent with the stop that 0034 built, and
  reports `failed` with the reason `over-budget`.
- An `over-budget` run queues no fix task.

## Definition of done

`./checks` exits 0. `test/run-cap.test.ts` runs a fake agent that appends usage lines past the cap and then sleeps. The run ends within one hold interval, the reason is `over-budget`, the ledger row holds the spend, and the fix store stays empty. Each case fails on the base.

## Verification

```sh
./checks
node --test test/run-cap.test.ts
./bin/loom issue check plan/issues/0053-the-run-cap.md
```

## Non-goals

- A limit at the provider. The owner sets that on the worker's key.
- A cap on turns or on context size.
- Editing `LANES.md`.

## Surface delta

added: `LOOM_RUN_CAP_USD`, the reason `over-budget`, `test/run-cap.test.ts`

modified: `src/runner.ts`, `src/worker.ts`, `src/fix.ts`, `README.md`

## Size

S
