---
id: 0054-the-issue-check-refuses-a-large-issue
blocked-by: []
budget: 1
touches: [src/issue.ts, test/issue.test.ts, plan/PROTOCOL.md]
brief: plan/issues/0054-the-issue-check-refuses-a-large-issue.md
resolves: []
approved: 2026-12-03
size: S
---
# The issue check refuses a large issue

Accepted by the owner, 2026-12-03. Written by the principal.

On 3 Dec the one issue marked `L` that ran spent $0.49 and landed no commit. The
issues marked `S` and `M` that landed cost under $0.03 each. The owner's word:
"anything marked L needs to go".

## Seam

The plan and the queue.

## What to build

- `loom issue check` refuses an issue whose size is `L`. The message says to
  split it.
- An issue that names an amendment in its first twelve lines passes. That
  issue is history and does not run.
- `plan/PROTOCOL.md` says that an issue is `S` or `M`, and that `L` means split.

## Definition of done

`./checks` exits 0 on the tree as it stands. `test/issue.test.ts` gains three cases: an `L` issue fails, an amended `L` issue passes, and an `M` issue passes. The first fails on the base.

## Verification

```sh
./checks
node --test test/issue.test.ts
./bin/loom issue check plan/issues/0054-the-issue-check-refuses-a-large-issue.md
```

## Non-goals

- Measuring size from the brief's text. No count has evidence behind it yet.
- An estimate by the worker. The principal keeps issues small, and this check holds the rule.
- Editing `LANES.md`.

## Surface delta

modified: `src/issue.ts`, `test/issue.test.ts`, `plan/PROTOCOL.md`

## Size

S
