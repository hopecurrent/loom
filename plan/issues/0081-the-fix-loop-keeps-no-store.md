---
id: 0081-the-fix-loop-keeps-no-store
blocked-by: [0067-the-tick-lands]
budget: 1
touches: [src/fix.ts, test/fix.test.ts]
brief: plan/issues/0081-the-fix-loop-keeps-no-store.md
resolves: []
approved: 2026-12-04
size: S
---
# The fix loop keeps no store of its own

Accepted by the owner, 2026-12-04, who asked for smaller issues that run side by side. Written by the principal.

Amendment `0008-2026-12-04-smaller-and-side-by-side.md` split a larger issue into this one and its neighbours.

The tick now does what the batch weaver and the fix loop did (0065 to 0067). This issue removes one part of the old code.

## Seam

The fix loop and the thread record.

## What to build

- `src/fix.ts` keeps `fixTaskText` and what the tick imports. Its own store
  and the code that reads and writes it leave.
- The tests for the removed code leave with it.
- If `src/worker.ts` still imports something this issue would remove, leave
  that export in place and name it in the final message. 0082 removes the call.

## Definition of done

`./checks` exits 0. `grep -rn "fix.db" src/fix.ts` prints no line.

## Verification

```sh
./checks
grep -rn "fix.db" src/fix.ts; test $? -eq 1
./bin/loom issue check plan/issues/0081-the-fix-loop-keeps-no-store.md
```

## Non-goals

- Any change to `src/worker.ts` (0082) or `src/weaver.ts` (0080).
- Deleting a deployment's `fix.db` file.
- Editing `LANES.md`.

## Surface delta

removed: the fix loop's own store

modified: `src/fix.ts`, `test/fix.test.ts`

## Size

S
