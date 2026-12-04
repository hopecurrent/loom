---
id: 0084-a-run-finds-the-commit-on-any-branch
blocked-by: [0064-a-result-names-its-candidate]
budget: 1
touches: [src/runner.ts, test/left-branch.test.ts]
brief: plan/issues/0084-a-run-finds-the-commit-on-any-branch.md
resolves: []
approved: 2026-12-04
size: S
---
# A run finds the worker's commit on whatever branch holds it

Accepted by the owner, 2026-12-04. Written by the principal.

On 4 Dec the worker for 0053 made a branch of its own and committed there. Its checks were green. Loom looked at `job/0053`, found no commit, and recorded a failed run. The principal moved the branch by hand.

## Seam

The runner, after the agent ends.

## What to build

- When the agent ends, the runner reads the worktree's `HEAD`.
- If `HEAD` is a descendant of the job's base and sits on another branch, the
  runner moves the job's branch to `HEAD`, and the log says which branch the
  worker made.
- If `HEAD` is not a descendant of the base, the run fails with a reason that
  names both commits.

## Definition of done

`./checks` exits 0. `test/left-branch.test.ts` runs a fake agent that makes a branch and commits on it. The run succeeds, and the job's branch holds that commit. A second fake agent checks out an unrelated commit, and that run fails with the named reason. Each case fails on the base.

## Verification

```sh
./checks
node --test test/left-branch.test.ts
./bin/loom issue check plan/issues/0084-a-run-finds-the-commit-on-any-branch.md
```

## Non-goals

- The prompt's words (0085).
- A worker that commits nothing.
- Editing `LANES.md`.

## Surface delta

added: `test/left-branch.test.ts`

modified: `src/runner.ts`

## Size

S
