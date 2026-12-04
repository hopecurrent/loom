---
id: 0068-the-old-weaver-leaves
blocked-by: [0067-the-tick-lands]
budget: 1
touches: [src/weaver.ts, src/fix.ts, src/main.ts, src/worker.ts, test/weaver.test.ts, test/fix.test.ts, README.md, AGENTS.md, DESIGN.md, plan/PROTOCOL.md]
brief: plan/issues/0068-the-old-weaver-leaves.md
resolves: []
size: M
---
# The batch weaver and the fix store leave

Amended: 0008-2026-12-04-smaller-and-side-by-side.md—split into 0080 to 0083; this issue does not run


A weaver today is one long command that polls a batch and exits. Loom must also run where no process lives for long. A timer outside loom calls one command, and that command does one pass.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

Loom's verbs.

## What to build

- `loom weaver start` and `loom weaver show` leave. `src/weaver.ts` keeps
  only what the tick imports.
- The fix loop stops keeping its own store. `src/fix.ts` keeps `fixTaskText`
  and what the tick imports.
- The worker stops queueing a fix task after a failed run. `decide` does that.
- The tests for the removed code leave with it.
- The docs name the tick and the thread record in place of the batch weaver.

## Definition of done

`./checks` exits 0. `loom weaver start` prints the usage and exits 2. `grep -rn "fix.db" src` prints no line.

## Verification

```sh
./checks
./bin/loom weaver start; test $? -eq 2
./bin/loom issue check plan/issues/0068-the-old-weaver-leaves.md
```

## Non-goals

- Deleting a deployment's `fix.db` or `weaver.db` file.
- Removing `LANES.md`. The spec's check requires the file today.
- Editing `LANES.md`.

## Surface delta

removed: the `weaver start` and `weaver show` verbs, the fix loop's own store

modified: `src/weaver.ts`, `src/fix.ts`, `src/main.ts`, `src/worker.ts`, their tests, `README.md`, `AGENTS.md`, `DESIGN.md`, `plan/PROTOCOL.md`

## Size

M
