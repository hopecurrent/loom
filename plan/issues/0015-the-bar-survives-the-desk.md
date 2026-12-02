---
id: 0015-the-bar-survives-the-desk
priority: 16
blocked-by: []
touches: [LANES.md, .gitignore, src/runner.ts]
brief: plan/issues/0015-the-bar-survives-the-desk.md
size: S
---
# The bar survives the desk

This brief records what landed. Nothing in it is open.

`0014` put a session in a worktree. Two things still let the primary checkout
drift from the work: a lane row that stayed open after its branch merged, and a
run's work directory that showed up in the tree it ran beside.

## Seam

the lane table and the run's work directory → the two trees a reader trusts,
the primary checkout and a candidate's tree

## What the tree does

- A lane row closes when its branch merges. The row's `branch` cell reads
  `main` and its `state` cell reads `done`, in the commit that closes the lane
  (`work-item-file-in-repo`); "How to read it" in `LANES.md` says `main` once
  merged.
- A run's work directory is `var/worktrees/<id>` under the directory loom runs
  from (`DEFAULT_WORKTREES_DIR` in `src/runner.ts`). `.gitignore` lists `var/`,
  so the directory is in neither the primary checkout's status nor a candidate's
  tree.
- The log, the databases, and the cost CSVs sit under the same `var/`, so the
  one ignore line covers them.

| what | where | tier |
|---|---|---|
| the lane closes with its merge | `LANES.md` | prose |
| the lane table's shape | `./checks`, the spec's `standards.py` | script |
| the work directory's path | `src/runner.ts`, `test/runner.test.ts` | test |
| the work directory stays out | `.gitignore` | list |

## Invariants

1. A lane that merged reads `done` on `main`; `in progress` names a branch.
2. A run's work directory is under `var/`, and `var/` is ignored.

## Definition of done

The lanes table has no `in progress` row without a branch.
`test/runner.test.ts` asserts the worktree is under `var/worktrees/<id>`.
`git check-ignore var/worktrees/x` prints the path.
The issue gate accepts this brief.

## Verification

```sh
git check-ignore var/worktrees/x
./bin/loom issue check plan/issues/0015-the-bar-survives-the-desk.md
./checks
```

`./checks` runs `standards.py` on the lanes table: a state outside the set, a
`waiting` row with nothing it waits on, and an `in progress` row with no branch
all fail it. It does not compare a row with git, so a row whose branch merged
and was never closed still passes; the commit that merges a lane closes its row,
and a reader of `LANES.md` is the check for that.

## Non-goals

- a check that compares each lane row with the branches git holds
- moving the work directory out of `var/`
- reopening `0014`, whose brief this lane once shared

## Surface delta

none; this brief records the tree as it stands

## Size

S
