---
id: 0063-the-job-names-its-model
blocked-by: [0062-the-job-names-its-input-commit]
budget: 1
touches: [src/core/states.ts, src/store.ts, src/cli.ts, src/runner.ts, bin/loom-worker, test/job-model.test.ts, specs/01-jobs.md]
brief: plan/issues/0063-the-job-names-its-model.md
resolves: [runtime-config-from-environment]
approved: 2026-12-03
size: S
---
# The job names its model

Amended: 0008-2026-12-04-smaller-and-side-by-side.md—the new column joins the store's list of added columns, and the store-upgrade test covers it

Accepted by the owner, 2026-12-03. Written by the principal.

The model comes from the worker's environment, and so the wrong model ran on 3 Dec.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The broker's job record and the worker.

## What to build

- A job gains `model`. `loom enqueue` takes `--model=ID`. The flag stays
  optional.
- With a model on the job, `bin/loom-worker` runs that model. With none, it
  uses `LOOM_MODEL` as today.
- The worker refuses a job whose model is outside `LOOM_MODELS_ALLOWED`, and
  spends no money on it.
- After the run, the runner compares the model in the usage lines with the
  job's. A difference fails the run with the reason `configuration`.
- `specs/01-jobs.md` states the rule with an id.

## Definition of done

`./checks` exits 0. `test/job-model.test.ts` holds one case per bullet, and each fails on the base.

## Verification

```sh
./checks
node --test test/job-model.test.ts
./bin/loom issue check plan/issues/0063-the-job-names-its-model.md
```

## Non-goals

- The candidate (0064).
- Editing `LANES.md`.

## Surface delta

added: the job field `model`, the flag `--model`, `test/job-model.test.ts`

modified: `src/core/states.ts`, `src/store.ts`, `src/cli.ts`, `src/runner.ts`, `bin/loom-worker`, `specs/01-jobs.md`

## Size

S
