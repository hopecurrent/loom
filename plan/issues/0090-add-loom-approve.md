---
id: 0090-add-loom-approve
blocked-by: []
budget: 1
touches: [src/approve.ts, src/cli.ts, src/main.ts, specs/01-jobs.md, test/approve.test.ts, GETTING-STARTED.md]
brief: plan/issues/0090-add-loom-approve.md
resolves: []
approved: 2026-12-04
size: S
---
# Add `loom approve`: hand one approved issue to loom

Accepted by the owner, 2026-12-04. Written by the principal.

Loom finds work by scanning `plan/issues`. This issue adds the other way in:
one command that hands loom one issue. The tick still scans after this issue;
0091 changes that.

## Seam

The command line and the thread store. `src/core/decide.ts` and `src/tick.ts` do not
change.

## What to build

```
loom approve --repo=NAME --issue=PATH [--base=main]
```

- It reads `PATH` at the commit `--base` names in the target's clone, with
  `git show`, as `src/approved.ts` does. It never reads the working tree.
- It opens one thread for that target and issue, in state `waiting`, with
  that commit as the input commit. The model and the budgets come from the
  same places the tick's `open-thread` takes them today.
- It prints one line that holds the issue, the commit, and `waiting`.
- `specs/01-jobs.md` gains the rule `JOB-approve`: an issue becomes a thread
  when `loom approve` names it.

It refuses, with exit status 1 and a line that names the cause, when:

- the file is absent at that commit;
- the file has no `approved:` date at that commit;
- the store already holds a thread for that target and issue;
- a `blocked-by` id has no thread in the store (the line names the id).

## Invariants

- A refused call writes no row. (Held by `test/approve.test.ts`.)
- An uncommitted `approved:` line approves nothing. (Same test.)
- The thread's input commit is the commit the verb read the file at. (Same test.)

## Definition of done

`./checks` exits 0. `test/approve.test.ts` is the one test file for
`JOB-approve`. It covers the three invariants and the four refusals. It uses a
temporary repository and a temporary store. It fails on the base, where the
verb does not exist.

The test removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_PREFIX`
from the environment it gives git, as `test/approved.test.ts` does.

## Verification

```sh
./checks
node --test test/approve.test.ts
./bin/loom issue check plan/issues/0090-add-loom-approve.md
```

## Non-goals

- Any change to the tick or to `decide` (0091).
- Removing `loom approved` or `src/approved.ts`.
- Approving more than one issue in one call.
- Editing `LANES.md`.

## Surface delta

added: `loom approve`, `src/approve.ts`, `test/approve.test.ts`, `JOB-approve`

modified: `src/cli.ts`, `src/main.ts`, `specs/01-jobs.md`, `GETTING-STARTED.md`

## Size

S
