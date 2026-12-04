---
id: 0082-the-worker-queues-no-fix
blocked-by: [0067-the-tick-lands]
budget: 1
touches: [src/worker.ts, test/worker.test.ts, test/worker-main.test.ts]
brief: plan/issues/0082-the-worker-queues-no-fix.md
resolves: []
approved: 2026-12-04
size: S
---
# The worker queues no fix after a failed run

Accepted by the owner, 2026-12-04, who asked for smaller issues that run side by side. Written by the principal.

Amendment `0008-2026-12-04-smaller-and-side-by-side.md` split a larger issue into this one and its neighbours.

The tick now does what the batch weaver and the fix loop did (0065 to 0067). This issue removes one part of the old code.

## Seam

The worker and `decide`.

## What to build

- The worker stops queueing a fix task after a failed run. `decide` starts
  the next attempt, and the tick queues it (0077).
- The tests that expect the worker's own fix task change to expect none.

## Definition of done

`./checks` exits 0. A test in `test/worker.test.ts` runs a worker over a job that fails, and asserts that the queue holds no new job afterwards. It fails on the base.

## Verification

```sh
./checks
node --test test/worker.test.ts
./bin/loom issue check plan/issues/0082-the-worker-queues-no-fix.md
```

## Non-goals

- Any change to `src/fix.ts` (0081) or `src/weaver.ts` (0080).
- Editing `LANES.md`.

## Surface delta

modified: `src/worker.ts`, `test/worker.test.ts`, `test/worker-main.test.ts`

## Size

S
