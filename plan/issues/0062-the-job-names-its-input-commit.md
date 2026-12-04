---
id: 0062-the-job-names-its-input-commit
blocked-by: [0053-the-run-cap]
budget: 1
touches: [src/core/states.ts, src/store.ts, src/cli.ts, src/runner.ts, test/input-commit.test.ts, specs/01-jobs.md]
brief: plan/issues/0062-the-job-names-its-input-commit.md
resolves: [runtime-config-from-environment]
approved: 2026-12-03
size: S
---
# The job names its input commit

Accepted by the owner, 2026-12-03. Written by the principal.

A job's brief is an absolute path into the owner's checkout. The run reads that file as it stands when the run starts, even when no commit holds it.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The broker's job record and the runner.

## What to build

- A job gains `input_commit`. `loom enqueue` takes `--input-commit=SHA`. The
  flag stays optional, so today's callers keep working.
- With an input commit, `task` is a path inside the repository. The runner
  reads the brief from the job's worktree.
- The runner first checks that the file at that path matches the input commit.
  A mismatch fails the run with the reason `configuration`.
- `specs/01-jobs.md` states the rule with an id.

## Definition of done

`./checks` exits 0. `test/input-commit.test.ts` edits the file after the enqueue and asserts that the old text ran. A second case holds the mismatch. Each fails on the base.

## Verification

```sh
./checks
node --test test/input-commit.test.ts
./bin/loom issue check plan/issues/0062-the-job-names-its-input-commit.md
```

## Non-goals

- The model (0063) and the candidate (0064).
- Editing `LANES.md`.

## Surface delta

added: the job field `input_commit`, the flag `--input-commit`, `test/input-commit.test.ts`

modified: `src/core/states.ts`, `src/store.ts`, `src/cli.ts`, `src/runner.ts`, `specs/01-jobs.md`

## Size

S
