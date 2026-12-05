---
id: 0105-write-a-whole-thread-to-the-store
blocked-by: []
budget: 1
touches: [src/thread.ts, specs/01-jobs.md, test/thread-copy.test.ts]
brief: plan/issues/0105-write-a-whole-thread-to-the-store.md
resolves: []
approved: 2026-12-05
size: S
---
# Add a store method that writes a whole thread

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

Loom keeps one record for each approved issue. Loom calls that record a thread. The thread store can open a new thread, and the store can move a thread from one status to the next. The store cannot write a thread that already has a history, such as a thread that landed in another install of loom.

## Cause

`create` in `src/thread.ts` takes the fields of a new thread only. The list of attempts, the amount spent, the candidate, the commit of the landing, and both times have no way in.

## Seam

One new public method on `ThreadDb` in `src/thread.ts`, placed after `create`. The method uses three private members that exist: `inTransaction`, `write`, and `appendEvent`. Change no other method. Change no file in `src/core`.

## What to build

Build exactly what this section lists. Use the names, the signatures, and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- Add this method to `ThreadDb`:

```ts
copyIn(thread: Thread, at: number, detail: string): ThreadWrite
```

- Inside one `inTransaction` call, the method does these steps in order:
  1. When `this.get(thread.target, thread.issue)` returns a thread, return `{ ok: false, reason: "invalid", message }`. The message is `a thread for ISSUE on TARGET already exists`, the same sentence that `create` returns.
  2. Call `this.write(thread)`. Every field goes in as given, `createdAt` and `updatedAt` included.
  3. Call `this.appendEvent(at, thread, "copy-in", thread.state, detail)`.
  4. Return `{ ok: true, thread, event }`.
- Add the rule `JOB-thread-copy` to section 2 of `specs/01-jobs.md`, after `JOB-resume`. The rule says in two sentences what the four steps do. Write the rule in the form of `JOB-resume`.

## Definition of done

`./checks` exits 0. `test/thread-copy.test.ts` is the one test file for `JOB-thread-copy`. Each case opens a store with `ThreadDb.open` on a file in a new temporary folder, and removes the folder at the end.

Every case uses this thread, with the named fields changed:

```ts
const BASE: Thread = {
  target: "app", issue: "0001-a", inputCommit: "a".repeat(40), model: "m",
  budgetMicroUsd: 1_000_000, budgetAttempts: 2, state: "waiting", attempts: [],
  spentMicroUsd: 0, candidate: null, landedCommit: null, reason: null,
  createdAt: 1000, updatedAt: 2000,
};
```

The test file has three cases:

1. `copyIn` gets `BASE` with `state: "landed"`, `attempts: ["0001-a-1", "0001-a-2"]`, `spentMicroUsd: 7700`, and `landedCommit: "b".repeat(40)`, with `at` 5000 and the detail `from /old`. The result has `ok: true`. `get("app", "0001-a")` then equals the thread that went in, by `assert.deepEqual`. This case fails on the base.
2. After case 1's call, `events("app", "0001-a")` has length 1. The event has the transition `copy-in`, `at` 5000, `fromState` and `toState` both `landed`, and the detail `from /old`.
3. A second `copyIn` for the same thread with `state: "parked"` returns `ok: false` with the reason `invalid`. `get` still returns the landed thread, and `events` still has length 1.

## Verification

```sh
./checks
node --test test/thread-copy.test.ts
./bin/loom issue check plan/issues/0105-write-a-whole-thread-to-the-store.md
```

## Non-goals

- Any command that calls the method.
- Copying the events of a thread from another store.
- Checking the thread's fields. The caller hands in a thread that another store returned.
- Editing `LANES.md`.

## Surface delta

added: `ThreadDb.copyIn`, `test/thread-copy.test.ts`, `JOB-thread-copy`

modified: `src/thread.ts`, `specs/01-jobs.md`

## Size

S
