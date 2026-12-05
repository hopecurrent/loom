---
id: 0099-update-the-base-branch-before-each-pass
blocked-by: []
budget: 1
touches: [src/tick.ts, src/approve.ts, specs/01-jobs.md, test/tick-base.test.ts, GETTING-STARTED.md, deploy/README.md]
brief: plan/issues/0099-update-the-base-branch-before-each-pass.md
resolves: []
approved: 2026-12-05
size: S
---
# Update the base branch from the remote before each scheduler pass

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

When someone pushes to the remote's `main` from another place, loom keeps reading the old `main`. `loom approve` then refuses an issue that the new `main` holds. On 2026-12-04 the principal had to update the clone by hand.

## Cause

Loom reads `main` from its own clone of the target (`commitOf`, `src/tick.ts:114` and `src/approve.ts:75`).

The scheduler pass updates that clone with `git fetch --prune --all` (`src/tick.ts:256`). What that command updates depends on a setting in the clone.

- With git's default setting, the command updates `origin/main` and leaves `main` unchanged. Loom reads `main`, so loom sees no change.
- `GETTING-STARTED.md` tells the reader to change the setting to `+refs/heads/*:refs/heads/*`. With that setting and `--prune`, the command deletes every branch in the clone that the remote does not have. That includes the branch of a job that a worker is still running. The principal confirmed this in a scratch repository on 2026-12-05.

`loom approve` does not fetch at all.

## Seam

The function `fetchRemote` in `src/tick.ts`, and its one new caller in `src/approve.ts`.

## What to build

- `fetchRemote` takes the base branch as an argument. It runs one fetch that names that branch only, from the remote's branch to the clone's branch of the same name. It does not prune, and it does not depend on the clone's fetch setting.
- The fetch is fast-forward only. If the clone's base branch has a commit that the remote lacks, the pass stops with exit status 1 and a line that names both commits.
- `loom approve` calls the same function before it reads the issue.
- A clone with no remote stays unchanged, as today.
- `specs/01-jobs.md` gains the rule `JOB-base-current`: a pass and an approval read the base branch as the remote has it.
- `GETTING-STARTED.md` and `deploy/README.md` lose the instruction to change the clone's fetch setting.

## Definition of done

`./checks` exits 0. `test/tick-base.test.ts` is the one test file for `JOB-base-current`. Each case uses a temporary remote and a temporary clone with git's default fetch setting. It has four cases:

1. After a new commit reaches the remote's `main`, one pass leaves the clone's `main` at that commit. This case fails on the base.
2. A branch `job/x` that exists only in the clone still exists after the pass.
3. `loom approve` accepts an issue that only the remote's new `main` holds.
4. When the clone's `main` has a commit that the remote lacks, the pass exits 1 and names both commits.

The test removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_PREFIX` from the environment that it gives to git, as `test/approved.test.ts` does.

## Verification

```sh
./checks
node --test test/tick-base.test.ts
./bin/loom issue check plan/issues/0099-update-the-base-branch-before-each-pass.md
```

## Non-goals

- Any change to the merge step or to the worker.
- Fetching any branch other than the base branch.
- Editing `LANES.md`.

## Surface delta

added: `test/tick-base.test.ts`, `JOB-base-current`

modified: `src/tick.ts`, `src/approve.ts`, `specs/01-jobs.md`, `GETTING-STARTED.md`, `deploy/README.md`

## Size

S
