---
affects: [0064]
owner: the owner
expires: 0064
status: closed
---
# A candidate is one rule

On 2026-12-04 the worker for 0064 stopped after two minutes and changed no
file. The brief asked for a rule "with an id" and named none. It also asked
for two things that loom's own rule keeps apart: what a job holds, and what
two verbs print. Each rule has one test file, and the brief named one
file. The worker would not invent an id, and that was right.

The change is permanent. No deferral waits to expire, and the `Amended:` line
at the top of the issue is the catch-up.

## What the tree said

The line numbers are those of commit `f1752a2`.

- `plan/issues/0064-a-result-names-its-candidate.md`, line 31: "`loom leases` and `loom events` show the branch and the head."
- `plan/issues/0064-a-result-names-its-candidate.md`, line 32: "`specs/01-jobs.md` states the rule with an id."

## What it says now

- The rule is `JOB-candidate`. It follows `JOB-input-commit` (0062) and
  `JOB-model` (0063), and its test is `test/candidate.test.ts`.
- The issue holds the job's data and the store's refusal. What the two verbs
  print is not in it. The tick reads the store.

## What each issue does

- `0064`: states `JOB-candidate`, and leaves `loom leases` and `loom events` as they are.
