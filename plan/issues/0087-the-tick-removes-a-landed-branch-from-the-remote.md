---
id: 0087-the-tick-removes-a-landed-branch-from-the-remote
blocked-by: [0067-the-tick-lands]
budget: 1
touches: [src/tick.ts, src/forge.ts, test/tick-land.test.ts]
brief: plan/issues/0087-the-tick-removes-a-landed-branch-from-the-remote.md
resolves: []
approved: 2026-12-04
size: S
---
# The tick removes a landed job's branch from the remote

Accepted by the owner, 2026-12-04. Written by the principal.

The forge pushes a candidate's `job/` branch to the remote before it lands (`src/forge.ts:101`). After the land, 0067 deletes the branch from the clone. Nothing deletes it from the remote, so each landed issue leaves one branch there.

## Seam

The tick and the forge.

## What to build

- When the tick applies `remove-worktree` for a landed thread, the forge
  deletes each of the thread's `job/` branches from the remote.
- A branch the remote does not have counts as deleted.
- The tick logs a refused delete and goes on. The next tick tries again.

## Definition of done

`./checks` exits 0. A case in `test/tick-land.test.ts` lands an issue in a temporary repository and asserts that the remote holds no `job/` branch afterwards. A second case removes the branch from the remote first and asserts the same end. Each fails on the base.

## Verification

```sh
./checks
node --test test/tick-land.test.ts
./bin/loom issue check plan/issues/0087-the-tick-removes-a-landed-branch-from-the-remote.md
```

## Non-goals

- Deleting a branch of a thread that has not landed.
- Deleting any branch that does not start with `job/`.
- Editing `LANES.md`.

## Surface delta

modified: `src/tick.ts`, `src/forge.ts`, `test/tick-land.test.ts`

## Size

S
