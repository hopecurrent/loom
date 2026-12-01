---
id: 0014-where-a-session-works
priority: 15
blocked-by: []
touches: [AGENTS.md, .githooks/pre-commit, checks, quality/standards-known.txt]
brief: plan/issues/0014-where-a-session-works.md
size: S
---
# Where a session works

A session that works in the primary checkout parks the one tree the owner and
the next session read on a branch no lane names. `~/hopecurrent/loom` sat on
`docs/prose-pass`, one commit ahead of `main`, named in no row.

## Seam

the tree a session commits in

## What to build

- `AGENTS.md` states the worktree rule and the commands.
- `.githooks/pre-commit` refuses a commit in the primary checkout on a branch other than `main`.
- `checks` runs the spec's `tools/standards.py` on the LANES table.
- `quality/standards-known.txt` lists what that check found on the day it arrived.
- `main` itself and a merge commit pass through, and `git commit --no-verify` stays git's own escape.

| what | where | tier |
|---|---|---|
| the rule | `AGENTS.md`, "Where you work" | prose |
| the refusal | `.githooks/pre-commit` | hook |
| the LANES check | `checks` | script |
| the known faults | `quality/standards-known.txt` | list |

The hook compares `git rev-parse --git-dir` with `--git-common-dir`. Equal
means the primary checkout, and a branch other than `main` there costs a
refusal with the command that fixes it.

## Invariants

1. the primary checkout commits only on `main`
2. a refusal names the command that fixes it
3. the known-fault list only shrinks

## Definition of done

The hook refuses a commit in the primary checkout on a branch and names the worktree command.
A commit there on `main` passes.
The standards check reads `quality/standards-known.txt` and a removed line fails.

## Verification

Run `.githooks/pre-commit` in the primary checkout on a branch and it prints the refusal and exits 1.
`./checks` runs `standards.py` and a known fault removed from the list fails the check.
No automated test covers the hook, so a person runs the first line by hand.

## Non-goals

- putting a session in the queue, which `~/hopecurrent/queue`'s `open-next` would do
- replacing `git commit --no-verify`
- a second hook directory
- holding `standards.py`'s `check_lanes` to what git has. It holds LANES to the shape `WORKING.md:412` states, so a branch with no row and a row whose branch git no longer has both still pass. That is lane 0015, which shares this file as its doc.

## Surface delta

changed: `AGENTS.md`, `.githooks/pre-commit`, `checks`, `quality/standards-known.txt`

## Size

S
