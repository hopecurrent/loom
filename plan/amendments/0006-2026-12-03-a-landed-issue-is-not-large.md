---
affects: [0007]
owner: the owner
expires: 0054
status: applied
---
# A landed issue is not a large issue

`0005-2026-12-03-no-large-issues.md` states the owner's rule: "anything marked
L needs to go". 0054 makes the issue check refuse an issue marked `L`, and lets
through an issue that names an amendment in its first twelve lines, because that
issue is history and does not run. `0007` landed, so it runs no more.

## What the tree said

`plan/issues/0007-land.md`, line 72:

- "L"

## What it says now

- An issue is `S` or `M`. `L` means split (0054).
- `0007` is `done` in `LANES.md`: it landed, and it does not run. Its size is
  not a claim about a run, so the check lets it through on this line alone.
- No other part of `0007` moves.

## What each issue does

- `0007`: nothing. It does not run; `src/land.ts` landed and 0019 and the
  controller build on it.
