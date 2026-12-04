---
id: 0067-the-tick-lands
blocked-by: [0079-the-tick-parks-and-notifies]
budget: 1
touches: [src/tick.ts, test/tick-land.test.ts]
brief: plan/issues/0067-the-tick-lands.md
resolves: [GATE-serial, ISO-cleanup]
approved: 2026-12-03
size: S
---
# The tick lands a candidate and removes its worktree

Amended: 0008-2026-12-04-smaller-and-side-by-side.md—waits on 0079, and no longer on 0066
Amended: 0010-2026-12-04-a-blocked-issue-waits-for-the-land.md—gains the blocked-issue case from 0077

Accepted by the owner, 2026-12-03. Written by the principal.

A weaver today is one long command that polls a batch and exits. Loom must also run where no process lives for long. A timer outside loom calls one command, and that command does one pass.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The tick and the forge.

## What to build

- The tick applies `land` through the forge, with the candidate's recorded
  head (0064). The thread moves to `landed` or records the refusal.
- The tick applies `remove-worktree`. It removes the worktrees of the thread's
  attempts and deletes their `job/` branches from the clone. The logs and the
  ledger rows stay.

## Definition of done

`./checks` exits 0. `test/tick-land.test.ts` uses a fake agent and a temporary repository. An approved issue ends as a commit on `main` over successive ticks. A failed first attempt and a green second attempt end on `main`. A landed thread leaves no worktree. A blocked issue starts only after its blocker lands. Each fails on the base.

## Verification

```sh
./checks
node --test test/tick-land.test.ts
./bin/loom issue check plan/issues/0067-the-tick-lands.md
```

## Non-goals

- Removing the old weaver verbs (0068).
- Editing `LANES.md`.

## Surface delta

added: `test/tick-land.test.ts`

modified: `src/tick.ts`

## Size

S
