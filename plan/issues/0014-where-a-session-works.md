# Where a session works (0014)

A session that works in the primary checkout parks the one tree the owner and
the next session read on a branch no lane names. `~/hopecurrent/loom` sat on
`docs/prose-pass`, one commit ahead of `main`, named in no row.

## The mechanism

| what | where | tier |
|---|---|---|
| the rule, and the commands | `AGENTS.md`, "Where you work" | prose |
| the hook refuses a commit in the primary checkout on a branch | `.githooks/pre-commit` | hook, deterministic |
| `checks` runs the spec's `tools/standards.py` on the LANES table | `checks` | script, deterministic |
| the faults that check found the day it arrived | `quality/standards-known.txt` | list, only shrinks |

The hook compares `git rev-parse --git-dir` with `--git-common-dir`: equal means
the primary checkout, and a branch other than `main` there costs a refusal. It
prints the command that fixes it. `main` itself and a merge pass through, and
`git commit --no-verify` is the escape git already gives.

Run `npm ci` once in a new worktree: git ignores `node_modules/`, so a fresh
worktree has none, and `./checks` needs `eslint` and `tsc` from it. It took
0.5 s here, from the npm cache. A worktree without it fails the check, and then
the commit.

## What this lane leaves out

- `standards.py`'s `check_lanes` holds the LANES file to the shape
  `WORKING.md:412` states, not to what git has. A branch with no row, and a row
  whose branch no longer exists, both still pass. That is the next lane.
- Nothing puts a session in a worktree yet. This repo is not in the queue
  (`~/hopecurrent/queue`), whose `open-next` creates `thread-flow-<id>` and
  starts the worker there. Until it takes a target, a session makes its own
  worktree from `AGENTS.md`.
