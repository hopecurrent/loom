---
affects: [0063, 0064, 0066, 0067, 0068, 0069, 0070]
owner: the owner
expires: 0083
status: closed
---
# Smaller issues, side by side

On 2026-12-04 the owner asked for smaller issues that run in parallel. Two
issues of size `M` remained in the tick's chain, and two issues waited on work
they do not use. On the same day 0062 landed a new column in the `jobs` table
with no step for a store that exists already, and the deployment's
`loom enqueue` failed until the principal added the column by hand.

The change is permanent. No deferral waits to expire, and the `Amended:` line
at the top of each issue is the catch-up.

## What the tree said

The line numbers are those of commit `a81fd15`, before the `Amended:` lines.

- `plan/issues/0066-the-tick-applies-the-queue-actions.md`, line 9: "size: M"
- `plan/issues/0068-the-old-weaver-leaves.md`, line 9: "size: M"
- `plan/issues/0067-the-tick-lands.md`, line 3: "blocked-by: [0066-the-tick-applies-the-queue-actions]"
- `plan/issues/0069-the-timer.md`, line 3: "blocked-by: [0067-the-tick-lands]"
- `plan/issues/0070-the-worker-image.md`, line 3: "blocked-by: [0035-state-outside-the-tree]"
- `plan/issues/0063-the-job-names-its-model.md` and
  `plan/issues/0064-a-result-names-its-candidate.md` each add a column, and
  neither names a store that exists already.

## What it says now

- An issue that shares no file with another runs beside it. 0069 and 0070
  touch only `deploy/`, the docs, and their own tests.
- 0066 is three issues, one for each pair of actions. They share
  `src/tick.ts`, so they run one after another.
- 0068 is four issues, one for each file group. They share no file, so they
  run side by side after 0067.
- An issue that adds a column adds it to the store's list of added columns,
  and the store-upgrade test opens an older store.

## What each issue does

- `0063`: adds its column to the store's list, and a case to `test/store-upgrade.test.ts`.
- `0064`: adds its column to the store's list, and a case to `test/store-upgrade.test.ts`.
- `0066`: nothing. It does not run. 0077 to 0079 replace it.
- `0067`: waits on 0079, and no longer on 0066.
- `0068`: nothing. It does not run. 0080 to 0083 replace it.
- `0069`: waits on no issue.
- `0070`: waits on no issue.
