---
id: 0080-the-weaver-verbs-leave
blocked-by: [0067-the-tick-lands]
budget: 1
touches: [src/weaver.ts, src/main.ts, test/weaver.test.ts]
brief: plan/issues/0080-the-weaver-verbs-leave.md
resolves: []
approved: 2026-12-04
size: S
---
# The batch weaver's verbs leave

Accepted by the owner, 2026-12-04, who asked for smaller issues that run side by side. Written by the principal.

Amendment `0008-2026-12-04-smaller-and-side-by-side.md` split a larger issue into this one and its neighbours.

The tick now does what the batch weaver and the fix loop did (0065 to 0067). This issue removes one part of the old code.

## Seam

Loom's verbs.

## What to build

- `loom weaver start` and `loom weaver show` leave. `src/weaver.ts` keeps
  only what the tick imports.
- The tests for the removed code leave with it.

## Definition of done

`./checks` exits 0. `loom weaver start` prints the usage and exits 2. `loom weaver tick` still runs.

## Verification

```sh
./checks
./bin/loom weaver start; test $? -eq 2
./bin/loom issue check plan/issues/0080-the-weaver-verbs-leave.md
```

## Non-goals

- The fix loop's store (0081), the worker (0082), and the docs (0083).
- Deleting a deployment's `weaver.db` file.
- Editing `LANES.md`.

## Surface delta

removed: the `weaver start` and `weaver show` verbs

modified: `src/weaver.ts`, `src/main.ts`, `test/weaver.test.ts`

## Size

S
