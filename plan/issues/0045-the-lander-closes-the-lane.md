---
id: 0045-the-lander-closes-the-lane
blocked-by: [0039-the-approved-port]
budget: 2
touches: [src/land.ts, src/forge.ts, src/lanes.ts, test/land-lane.test.ts, AGENTS.md, plan/PROTOCOL.md]
brief: plan/issues/0045-the-lander-closes-the-lane.md
resolves: [work-item-file-in-repo]
size: M
---
# The lander closes the lane

Amended: 0004-2026-12-03-the-controller.md—no job edits `LANES.md` once the thread record holds the lanes (0046, 0048); this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

Every job edits its own row in `LANES.md`, a file all jobs share. Two jobs that
run side by side change neighbouring lines, and the second to land meets a merge
conflict. On 3 Dec the gate refused `job/0034` for exactly that. Healing it with
a fix task (0044) costs a whole agent run to merge one table row.

The spec's rule `work-item-file-in-repo` says a lane closes with a commit that
changes its row. One writer can keep that rule without the collision, so the
lander becomes that writer.

## Seam

The lander and the lanes file. A candidate brings the work; the lander records
that the work landed.

## What to build

- `src/lanes.ts` holds two pure functions over the text of `LANES.md`. One reads
  a row's state by id. The other returns the text with one row's state set to
  `done` and its branch set to `main`, and changes no other byte.
- `loom land BRANCH --lane=ID`. After the lander merges `main` into the
  candidate and before it runs the checks, it closes the row for `ID` in the
  merged tree and adds that change to the merge commit. The checks then run on
  the tree that holds the closed row, and that tree is the one pushed.
- Without `--lane`, with no `LANES.md`, or with no row for the id, the lander
  changes nothing and lands as it does today.
- The forge passes the lane when it lands a job. The lane id is the leading
  digits of the task file's name (`0045` for `0045-the-lander-closes-the-lane.md`).
- `LANES.md` joins the policy paths. The lander refuses, with reason `policy`,
  a candidate whose own diff touches it. A person opens a lane with a commit
  outside the gate, as a person approves an issue (0039).
- `AGENTS.md` and `plan/PROTOCOL.md` say that a worker never edits `LANES.md`.

## Invariants

1. The tree that lands is the tree the checks saw, closed row included.
   (Tier 6: a test compares the pushed tree with the tree the checks ran in.)
2. Two candidates that touch different files both land with no conflict, and
   both rows read `done`. (Tier 6: a test lands two branches in a row.)
3. A candidate cannot close, open, or change a lane. (Tier 6: a test lands a
   branch that edits `LANES.md` and asserts the refusal and an unmoved `main`.)
4. Closing a row changes that row and nothing else. (Tier 4: a property test
   over generated tables asserts that every other line keeps its bytes.)

## Definition of done

`./checks` exits 0. `test/land-lane.test.ts` passes, and each case fails on the
base:

- a green candidate landed with `--lane` leaves its row `done` on `main`
- two candidates land in a row and both rows read `done`
- a candidate that edits `LANES.md` gets the refusal `policy`
- a lane id with no row lands and changes no row
- the property test over generated tables

## Verification

```sh
./checks
node --test test/land-lane.test.ts
./bin/loom issue check plan/issues/0045-the-lander-closes-the-lane.md
```

## Non-goals

- Opening a lane or marking one `in progress`. A person opens it; the store
  already says what runs.
- The fix task for a conflict in code (0044).
- Changing the deployment's agent prompt. The principal adds "never edit
  `LANES.md`" to it after this lands.

## Surface delta

added: `src/lanes.ts`, the `--lane` flag, `LANES.md` as a policy path, `test/land-lane.test.ts`

modified: `src/land.ts`, `src/forge.ts`, `AGENTS.md`, `plan/PROTOCOL.md`

## Size

M
