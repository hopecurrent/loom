---
id: 0093-github-forge-opens-a-pull-request
blocked-by: []
budget: 1
touches: [src/forge-github.ts, specs/04-gate.md, test/forge-github-submit.test.ts]
brief: plan/issues/0093-github-forge-opens-a-pull-request.md
resolves: []
approved: 2026-12-04
size: S
---
# Add a GitHub forge adapter that opens a pull request and removes the branch

Accepted by the owner, 2026-12-04. Written by the principal.

The forge port (`src/forge.ts:50`) has one adapter, the local one. This issue
adds the first two of the three answers for GitHub. The third, `land`, is
0094; here it throws "not built yet".

## Seam

The forge port. `src/forge.ts`, `src/land.ts` and `src/tick.ts` do not change.

## What to build

`src/forge-github.ts` exports `GitHubForge`, which implements `Forge`.

- `submit` pushes the branch to the remote, as the local adapter does. It
  then opens one pull request from the branch to the base, with `gh pr
  create`. When a pull request for that branch is open already, it opens no
  second one.
- `remove` deletes the branch from the remote, with the local adapter's rule:
  a branch the remote does not have counts as removed.
- The adapter runs `gh` and `git` by name, from the environment its caller
  hands over, so a test can put stand-ins first on `PATH`.
- `specs/04-gate.md` gains the rule `GATE-github-submit`: a candidate has at
  most one open pull request.

## Definition of done

`./checks` exits 0. `test/forge-github-submit.test.ts` is the one test file
for `GATE-github-submit`. It uses a stand-in `gh` that records its calls, and
a temporary repository with a bare remote. It covers three cases. One call opens a pull
request. A second call opens none. `remove` twice gives no error. It fails on
the base, where the file does not exist.

The test removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_PREFIX`
from the environment it gives git, as `test/approved.test.ts` does.

## Verification

```sh
./checks
node --test test/forge-github-submit.test.ts
./bin/loom issue check plan/issues/0093-github-forge-opens-a-pull-request.md
```

## Non-goals

- `land` (0094), and choosing the adapter in the tick (0095).
- A call to the real GitHub. The stand-in `gh` is the only one a test runs.
- Editing `LANES.md`.

## Surface delta

added: `src/forge-github.ts`, `test/forge-github-submit.test.ts`,
`GATE-github-submit`

modified: `specs/04-gate.md`

## Size

S
