---
id: 0064-a-result-names-its-candidate
blocked-by: [0063-the-job-names-its-model]
budget: 1
touches: [src/core/states.ts, src/store.ts, src/cli.ts, src/runner.ts, test/candidate.test.ts, specs/01-jobs.md]
brief: plan/issues/0064-a-result-names-its-candidate.md
resolves: [GATE-branch]
approved: 2026-12-03
size: S
---
# A green result names its branch and head

Amended: 0008-2026-12-04-smaller-and-side-by-side.md—the new column joins the store's list of added columns, and the store-upgrade test covers it
Amended: 0009-2026-12-04-a-candidate-is-one-rule.md—one rule, `JOB-candidate`; the two verbs' lines are out

Accepted by the owner, 2026-12-03. Written by the principal.

A green result records an outcome only. The lander then tests whatever the branch tip holds when it gets there.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The broker's job record and the runner.

## What to build

- `finish` takes the candidate, which names the branch and its head commit.
  The runner passes both.
- The store refuses a `succeeded` result with no candidate, inside its
  transaction.
- `specs/01-jobs.md` states the rule as `JOB-candidate`, beside `JOB-model`.

## Definition of done

`./checks` exits 0. `test/candidate.test.ts` is the test for `JOB-candidate`. It holds one case for each of the first two bullets, and each fails on the base.

## Verification

```sh
./checks
node --test test/candidate.test.ts
./bin/loom issue check plan/issues/0064-a-result-names-its-candidate.md
```

## Non-goals

- What `loom leases` and `loom events` print.
- Changing the lander. 0067 passes it the recorded head.
- Editing `LANES.md`.

## Surface delta

added: the job fields `candidate_branch` and `candidate_head`, `test/candidate.test.ts`

modified: `src/core/states.ts`, `src/store.ts`, `src/cli.ts`, `src/runner.ts`, `specs/01-jobs.md`

## Size

S
