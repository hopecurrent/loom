---
id: 0086-a-candidate-opens-the-store-main-made
blocked-by: [0064-a-result-names-its-candidate]
budget: 1
touches: [test/store-from-main.test.ts]
brief: plan/issues/0086-a-candidate-opens-the-store-main-made.md
resolves: []
approved: 2026-12-04
size: S
---
# A candidate opens a store that main's schema made

Accepted by the owner, 2026-12-04. Written by the principal.

Issue 0062 landed on 4 Dec and added a column to `src/schema.sql`. Every test makes a new store, so the gate passed. The deployment's store had the old table, and every `loom enqueue` failed until the principal added the column by hand.

## Seam

The checks and the store.

## What to build

- `test/store-from-main.test.ts` reads `src/schema.sql` at the merge base
  with `origin/main`, through `git show`.
- It makes a database from that text, puts one job in it, opens it with the
  candidate's store, enqueues a second job, claims one, and reads both.
- A tree with no `origin/main` gets a pass, and the test says why.

## Definition of done

`./checks` exits 0. The test passes on the base. In a scratch copy, adding a column to `src/schema.sql` and to the store's queries, and leaving the store's list of added columns alone, makes the test fail. The worker's final message shows that failure's output.

## Verification

```sh
./checks
node --test test/store-from-main.test.ts
./bin/loom issue check plan/issues/0086-a-candidate-opens-the-store-main-made.md
```

## Non-goals

- Any change to `src/`.
- `fix.db`, `land.db`, and `weaver.db`.
- Editing `LANES.md`.

## Surface delta

added: `test/store-from-main.test.ts`

## Size

S
