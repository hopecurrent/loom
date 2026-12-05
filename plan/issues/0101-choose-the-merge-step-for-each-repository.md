---
id: 0101-choose-the-merge-step-for-each-repository
blocked-by: []
budget: 1
touches: [src/tick.ts, src/forge.ts, specs/04-gate.md, test/tick-forge.test.ts, GETTING-STARTED.md]
brief: plan/issues/0101-choose-the-merge-step-for-each-repository.md
resolves: []
approved: 2026-12-05
size: S
---
# Choose the merge step for each repository

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

Loom has two ways to make a finished branch part of `main`. The local way merges `main` into the branch, runs the checks in a container on this machine, and pushes. The GitHub way opens a pull request and waits for GitHub's checks. Loom always uses the local way, and no setting selects the GitHub way.

## Cause

Loom calls the merge step a forge. The scheduler pass builds the local one at `src/tick.ts:723`. A test can pass in another one. No other code path builds the GitHub one, `GitHubForge` in `src/forge-github.ts`.

Issue 0095 chose the merge step with one setting for the whole install. The owner withdrew 0095 on 2026-12-05, because each repository needs its own choice.

## Seam

The one place where the scheduler pass builds its merge step, and one new function that reads the repository's choice. Both merge steps stay unchanged.

## What to build

- A repository states its choice in the file `.loom/forge`. The file holds one word, `local` or `github`. Space and line ends around the word do not count.
- The scheduler pass reads the file from the commit of the base branch. `.loom/checks` already works the same way (`src/land.ts:34`). The pass never reads the file from a job's branch or from the working tree.
- A repository with no such file uses the local merge step, as today.
- For any other word, the pass stops before it applies an action. It exits with status 2 and prints one line that names the word and the two words it accepts.
- `specs/04-gate.md` gains the rule `GATE-forge-choice`.
- `GETTING-STARTED.md` describes the file. It also states what the GitHub merge step needs: the `gh` command signed in, and a `main` branch on GitHub that requires the check named `checks`.

A branch cannot change the choice for its own landing. `.loom/` is already a path that the gate refuses to let a branch change (`POLICY_PATHS`, `src/land.ts:40`).

## Definition of done

`./checks` exits 0. `test/tick-forge.test.ts` is the one test file for `GATE-forge-choice`. Each case uses a temporary repository and a temporary store. A stand-in `gh` command on the `PATH` records each call. The file has five cases:

1. With `github` in the file on `main`, a pass with a finished branch calls the stand-in `gh` to open a pull request. This case fails on the base.
2. With no file, the same pass lands the branch with the local merge step and never calls `gh`.
3. With `local` in the file, the result equals case 2.
4. With the word `gitlab` in the file, the pass exits 2, names `gitlab`, `local`, and `github`, and applies no action.
5. With `local` on `main` and `github` on the job's branch, the pass uses the local merge step.

The test removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_PREFIX` from the environment that it gives to git, as `test/approved.test.ts` does.

## Verification

```sh
./checks
node --test test/tick-forge.test.ts
./bin/loom issue check plan/issues/0101-choose-the-merge-step-for-each-repository.md
```

## Non-goals

- Any change to either merge step.
- Adding a `.loom/forge` file to loom's own repository. Loom keeps the local merge step until the owner adds that file.
- A setting in the environment for the same choice.
- Editing `LANES.md`.

## Surface delta

added: `.loom/forge`, `test/tick-forge.test.ts`, `GATE-forge-choice`

modified: `src/tick.ts`, `src/forge.ts`, `specs/04-gate.md`, `GETTING-STARTED.md`

## Size

S
