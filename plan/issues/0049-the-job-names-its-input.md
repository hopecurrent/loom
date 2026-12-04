---
id: 0049-the-job-names-its-input
blocked-by: [0042-spending-caps]
budget: 2
touches: [src/core/states.ts, src/store.ts, src/cli.ts, src/runner.ts, src/worker.ts, bin/loom-worker, test/store.test.ts, test/runner.test.ts, test/worker-main.test.ts, specs/01-jobs.md, README.md]
brief: plan/issues/0049-the-job-names-its-input.md
resolves: [GATE-branch, runtime-config-from-environment]
size: M
---
# The job names its input and its model, and a result names its candidate

Amended: 0005-2026-12-03-no-large-issues.md—split into 0062 to 0064; this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

Part of the controller design the owner accepted on 2026-12-03
(`plan/amendments/0004-2026-12-03-the-controller.md`).

Three facts about a run live outside the job today.

- The brief is an absolute path into the owner's checkout. The run reads
  that file as it stands when the run starts, even when no commit holds it.
- The model comes from the worker's environment. That is how the wrong model
  ran on 3 Dec.
- A green result records an outcome only. The lander tests whatever the branch
  tip is when it gets there.

## Seam

The broker's job record and the worker.

## What to build

- A job gains `input_commit` and `model`. `loom enqueue` takes
  `--input-commit=SHA` and `--model=ID`. Both stay optional on the command
  line, so today's callers keep working.
- With an input commit, `task` is a path inside the repository, and the runner
  reads the brief from the job's worktree after checking that the file at that
  path matches the input commit. A mismatch fails the run with the reason
  `configuration`.
- With a model on the job, `bin/loom-worker` runs that model. It refuses the
  job, without spending, when the model is outside `LOOM_MODELS_ALLOWED`. With
  no model on the job it uses `LOOM_MODEL` as today.
- After the run, the runner compares the model the usage lines report with the
  job's. A difference fails the run with the reason `configuration`.
- `finish` takes the candidate: the branch and its head commit. The store refuses a
  `succeeded` result with no candidate. The job record keeps both, and
  `loom leases` and `loom events` show them.
- `specs/01-jobs.md` states the three rules with ids.

## Invariants

1. A run with an input commit reads the brief that commit holds. (Tier 6: a
   test edits the file after the enqueue and asserts the old text ran.)
2. A job's model is the model that ran, or the run failed. (Tier 6.)
3. Every `succeeded` job names a branch and a head commit. (Tier 3: `finish`
   refuses otherwise, in the store's transaction. A test holds the refusal.)

## Definition of done

`./checks` exits 0. The new cases in the three test files fail on the base.

## Verification

```sh
./checks
node --test test/store.test.ts test/runner.test.ts test/worker-main.test.ts
./bin/loom issue check plan/issues/0049-the-job-names-its-input.md
```

## Non-goals

- Offers, pools and a claim that filters by runner (`design/exchange.md`).
- Changing the lander. 0048 passes it the recorded head.

## Surface delta

added: the job fields `input_commit`, `model`, `candidate_branch`, `candidate_head`; the flags `--input-commit` and `--model`

modified: `src/core/states.ts`, `src/store.ts`, `src/cli.ts`, `src/runner.ts`, `src/worker.ts`, `bin/loom-worker`, the three test files, `specs/01-jobs.md`, `README.md`

## Size

M
