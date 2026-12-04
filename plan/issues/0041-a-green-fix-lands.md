---
id: 0041-a-green-fix-lands
blocked-by: [0040-the-weaver-tick]
budget: 2
touches: [src/weaver.ts, src/fix.ts, test/tick-fix.test.ts, LANES.md]
brief: plan/issues/0041-a-green-fix-lands.md
resolves: [GATE-candidate]
size: M
---
# A green fix lands

Amended: 0004-2026-12-03-the-controller.md—a fix is the thread's next attempt (0046, 0047); this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

When a run fails or a land comes back red, the fix loop queues a fix job. Its id
differs from the original job's, and its source reads `fix:<issue>`. Nothing
watches that job. A fix that ends green stays on its branch, and the issue never
reaches `main` without a person.

## Seam

The fix loop and the tick. The tick must know which issue a fix job serves.

## What to build

- The tick (0040) treats a `succeeded` job whose source is `fix:<issue>` as the
  candidate for that issue, and lands it by the same step.
- An issue counts as landed when its own job or any of its fix jobs landed. The
  tick then enqueues nothing more for it.
- When the fix loop reaches its cap and reports `needs:human`, the tick prints
  that line once for the issue, and `NOTIFY_CMD` receives it.

## Invariants

1. One issue lands at most once. (Tier 6: a test lands a fix and ticks again.)
2. A fix job for an issue that already landed never lands. (Tier 6.)

## Definition of done

`./checks` exits 0. `test/tick-fix.test.ts` passes, and each case fails on the
base:

- a failed run, then a green fix job, ends with the fix on `main`
- a red land, then a green fix job, ends with the fix on `main`
- two failed fixes end with one `needs:human` line and no third job

## Verification

```sh
./checks
node --test test/tick-fix.test.ts
./bin/loom issue check plan/issues/0041-a-green-fix-lands.md
```

## Non-goals

- Changing the cap or reading the issue's budget (0032).

## Surface delta

added: `test/tick-fix.test.ts`

modified: `src/weaver.ts`, `src/fix.ts`, `LANES.md`

## Size

M
