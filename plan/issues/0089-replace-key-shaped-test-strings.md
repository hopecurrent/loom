---
id: 0089-replace-key-shaped-test-strings
blocked-by: []
budget: 1
touches: [test/run-cap.test.ts, test/day-cap.test.ts]
brief: plan/issues/0089-replace-key-shaped-test-strings.md
resolves: []
approved: 2026-12-04
size: S
---
# Replace key-shaped placeholder strings in two tests

Accepted by the owner, 2026-12-04. Written by the principal.

`test/run-cap.test.ts:35` and `test/day-cap.test.ts:29` each define
`WORKER_KEY` as a string in the provider's key format. No key is in it, but the
publication guard reads the format, reports a credential, and refuses the push
of loom's `main`.

## Seam

Two test files. No file under `src/` changes.

## What to build

In both files `WORKER_KEY` becomes a value the guard does not report, for
example `"test-worker-key"`. If a test needs the provider's prefix to pass,
the test builds the value from two parts at run time, so the file never holds
the whole format on one line.

## Definition of done

`./checks` exits 0. The `git grep` line under "Verification" prints nothing.

## Verification

```sh
./checks
node --test test/run-cap.test.ts test/day-cap.test.ts
git grep -n -E 'sk-or-v1-[A-Za-z0-9]{20,}' -- test    # prints nothing
./bin/loom issue check plan/issues/0089-replace-key-shaped-test-strings.md
```

## Non-goals

- What the caps do. The cases stay as they stand.
- Adding the guard to `checks`. That file is gate policy; the owner's word
  puts it in by hand.
- Editing `LANES.md`.

## Surface delta

modified: `test/run-cap.test.ts`, `test/day-cap.test.ts`

## Size

S
