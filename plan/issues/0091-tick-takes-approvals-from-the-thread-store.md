---
id: 0091-tick-takes-approvals-from-the-thread-store
blocked-by: [0090-add-loom-approve]
budget: 1
touches: [src/approved.ts, src/tick.ts, specs/01-jobs.md, test/tick-approved.test.ts, GETTING-STARTED.md]
brief: plan/issues/0091-tick-takes-approvals-from-the-thread-store.md
resolves: []
approved: 2026-12-04
size: S
---
# Make the tick take approvals from the thread store, not from a directory scan

Accepted by the owner, 2026-12-04. Written by the principal.

The tick builds its `approved` list from every file in `plan/issues` at
`main` (`src/tick.ts:354`). An issue that landed before the tick existed has
an `approved:` line and no thread, so the tick would open a thread for it and
run it again.

## Seam

The approved port (`src/approved.ts:52`) and the one place the tick calls it.
`src/core/decide.ts` does not change.

## What to build

- A second adapter for the port, beside `FrontMatterApproved`. For one target
  it answers one entry for each thread that is neither `landed` nor `parked`.
- It reads each entry's `blocked-by` and priority from the issue file at the
  thread's own input commit, with `git show`. It lists no directory.
- The tick uses this adapter where it uses `FrontMatterApproved` today. The
  entry's commit is the thread's input commit.
- `specs/01-jobs.md` gains the rule `JOB-approved-from-store`: the tick
  starts work only for an issue that has a thread.
- `GETTING-STARTED.md` says that `loom approve` is how an issue reaches the
  tick.

## Invariants

- A file on `main` with an `approved:` date and no thread gives no action.
  (Held by `test/tick-approved.test.ts`.)
- A later tick queues an issue handed in with `loom approve`, once its
  blockers have landed. (Same test.)
- The existing tick tests pass. Where one of them relies on the scan to open a
  thread, it opens the thread itself first. (Held by `./checks`.)

## Definition of done

`./checks` exits 0. `test/tick-approved.test.ts` is the one test file for
`JOB-approved-from-store`. Its first case fails on the base, where the tick
prints `open-thread` for the file with no thread.

## Verification

```sh
./checks
node --test test/tick-approved.test.ts
./bin/loom issue check plan/issues/0091-tick-takes-approvals-from-the-thread-store.md
```

## Non-goals

- Removing `FrontMatterApproved`, `loom approved`, or the `open-thread`
  action from `decide`.
- New columns in the thread store.
- Editing `LANES.md`.

## Surface delta

added: the store adapter in `src/approved.ts`, `test/tick-approved.test.ts`,
`JOB-approved-from-store`

modified: `src/tick.ts`, `specs/01-jobs.md`, `GETTING-STARTED.md`

## Size

S
