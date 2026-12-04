---
id: 0050-the-allowed-models
blocked-by: []
budget: 1
touches: [src/worker.ts, test/allowed-models.test.ts, README.md]
brief: plan/issues/0050-the-allowed-models.md
resolves: [runtime-unattended-run-conditions]
approved: 2026-12-03
size: S
---
# A worker runs only an allowed model

Accepted by the owner, 2026-12-03. Written by the principal.

On 3 Dec a worker ran the wrong model and used up the month's credits. Loom records what a run cost and stops nothing.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The deployment and the worker.

## What to build

- `LOOM_MODELS_ALLOWED` is a comma-separated list of model ids. A worker with
  the variable unset refuses to start, exits 2, and names the variable.
- `loom worker check` refuses a model outside the list.
- `loom worker check` refuses a model with no rate in the rates table. A model
  loom cannot price cannot have a cap.
- `README.md` names the variable.

## Definition of done

`./checks` exits 0. `test/allowed-models.test.ts` holds one case per bullet, and each fails on the base.

## Verification

```sh
./checks
node --test test/allowed-models.test.ts
./bin/loom issue check plan/issues/0050-the-allowed-models.md
```

## Non-goals

- The day's cap (0051) and the run's cap (0053).
- Editing `LANES.md`.

## Surface delta

added: `LOOM_MODELS_ALLOWED`, `test/allowed-models.test.ts`

modified: `src/worker.ts`, `README.md`

## Size

S
