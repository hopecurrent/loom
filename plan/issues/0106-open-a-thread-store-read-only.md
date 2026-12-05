---
id: 0106-open-a-thread-store-read-only
blocked-by: [0105-write-a-whole-thread-to-the-store]
budget: 1
touches: [src/thread.ts, specs/01-jobs.md, test/thread-read-only.test.ts]
brief: plan/issues/0106-open-a-thread-store-read-only.md
resolves: []
approved: 2026-12-05
size: S
---
# Add a way to open a thread store read-only

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

Loom keeps one record for each approved issue. Loom calls that record a thread. A command that only reads the thread store of another install of loom still changes that install. The command can also create a store where none existed.

## Cause

`ThreadDb.open` in `src/thread.ts` creates the folder of the file, opens the file for writing, and runs the statements that create the tables. A wrong path produces a new, empty store.

## Seam

One new static method on `ThreadDb` in `src/thread.ts`, placed after `open`. Change no other method.

## What to build

Build exactly what this section lists. Use the names, the signatures, and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- Add this method to `ThreadDb`:

```ts
static openReadOnly(path: string): ThreadDb
```

- The method does these steps in order:
  1. When `existsSync(path)` is false, throw `new Error("no thread store at " + path)`. Create no folder and no file.
  2. Open the file with `new DatabaseSync(path, { readOnly: true })`. Run no statement from `SCHEMA`.
  3. Read the column names of the table `threads` with `PRAGMA table_info(threads)`.
  4. Check these fifteen names in this order: `target`, `issue`, `input_commit`, `model`, `budget_micro_usd`, `budget_attempts`, `state`, `attempts`, `spent_micro_usd`, `candidate_branch`, `candidate_head`, `landed_commit`, `reason`, `created_at`, `updated_at`. For the first name that the table lacks, close the file and throw `new Error("the thread store at " + path + " has no column " + name)`.
  5. Return `new ThreadDb(db)`.
- `get`, `all`, and `events` need no change. They work on the returned store.
- Add the rule `JOB-thread-read-only` to section 2 of `specs/01-jobs.md`, after `JOB-thread-copy`. The rule states steps 1, 2, and 4. Write the rule in the form of `JOB-resume`.

## Definition of done

`./checks` exits 0. `test/thread-read-only.test.ts` is the one test file for `JOB-thread-read-only`. Each case works in a new temporary folder and removes the folder at the end. "The bytes of the file" means `readFileSync` of the store's own file. SQLite can add files that end in `-wal` and `-shm` beside the store, and the cases ignore those two.

The test file has four cases:

1. A store made with `ThreadDb.open` gets two threads through `create`, and the test closes the store. `openReadOnly` on the same path returns a store whose `all()` has length 2. The bytes of the file are equal before and after. This case fails on the base.
2. `openReadOnly` on `join(dir, "var", "weaver.db")`, where nothing exists, throws an error whose message starts with `no thread store at `. Afterwards `readdirSync(dir)` is empty.
3. The test makes a file with `DatabaseSync` and the statement `CREATE TABLE threads (target TEXT, issue TEXT)`. `openReadOnly` throws an error whose message ends with `has no column input_commit`.
4. On the store from case 1 opened with `openReadOnly`, a call to `park("app", ISSUE, 1, "x")` throws. The bytes of the file are equal before and after.

## Verification

```sh
./checks
node --test test/thread-read-only.test.ts
./bin/loom issue check plan/issues/0106-open-a-thread-store-read-only.md
```

## Non-goals

- Any command that calls the method.
- Reading the job store or the record of the merge step.
- Checking the table `thread_events`.
- Editing `LANES.md`.

## Surface delta

added: `ThreadDb.openReadOnly`, `test/thread-read-only.test.ts`, `JOB-thread-read-only`

modified: `src/thread.ts`, `specs/01-jobs.md`

## Size

S
