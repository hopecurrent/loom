---
id: 0044-after-a-land
blocked-by: [0041-a-green-fix-lands]
budget: 2
touches: [src/weaver.ts, src/runner.ts, src/fix.ts, test/after-land.test.ts, LANES.md]
brief: plan/issues/0044-after-a-land.md
resolves: [ISO-cleanup]
size: M
---
# After a land, the worktree goes and a conflict heals

Amended: 0004-2026-12-03-the-controller.md—`decide` removes a landed thread's worktree and retries a conflict (0047, 0048); this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

The state root holds 32 job worktrees on 3 Dec; nothing removes one when its job
ends, though `ISO-cleanup` requires it. Two lanes that run side by side also
both edit `LANES.md`, and the second to land meets a merge conflict. The fix
loop takes a red land for `checks-failed` and `policy` only, so a conflict
waits for a person.

## Seam

The tick and what a finished job leaves behind.

## What to build

- When an issue lands, the tick removes the worktrees of its job and of its fix
  jobs, and deletes their `job/` branches from the clone. The log and the
  ledger row stay.
- When a job ends `failed`, `lost` or `cancelled`, its worktree stays until its
  issue lands or the owner cancels the issue. A person may need it.
- A land refused for `merge-conflict` queues one fix task, as a red check does.
  The task names the conflicting files and says to merge `main` into the branch
  and resolve them. The cap of two attempts applies.

## Invariants

1. A landed job leaves no worktree and no `job/` branch. (Tier 6.)
2. A failed job's worktree survives a tick. (Tier 6.)
3. A conflict queues one fix task for its head, never two. (Tier 6.)

## Definition of done

`./checks` exits 0. `test/after-land.test.ts` passes, and each case fails on the
base.

## Verification

```sh
./checks
node --test test/after-land.test.ts
./bin/loom issue check plan/issues/0044-after-a-land.md
```

## Non-goals

- Removing the 32 worktrees already on the desk. The owner decides those.
- Deriving a lane's state from git instead of from an edited row.

## Surface delta

added: `test/after-land.test.ts`, the fix loop's `merge-conflict` case

modified: `src/weaver.ts`, `src/runner.ts`, `src/fix.ts`, `LANES.md`

## Size

M
