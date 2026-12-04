---
id: 0038-the-land-test-cleans-up-after-git
blocked-by: []
budget: 1
touches: [test/land.test.ts, LANES.md]
brief: plan/issues/0038-the-land-test-cleans-up-after-git.md
resolves: []
size: S
---
# The land tests clean up after git finishes

Accepted by the owner, 2026-12-03. Written by the principal.

On 3 Dec one run of `./checks` failed at `test/land.test.ts:196` with
`ENOTEMPTY`, and the next run passed. The fixture's cleanup removes a directory
that git is still writing to. A check that fails at random teaches every session
to run it twice.

## Seam

The land tests' fixture and its temporary directories.

## What to build

- Find what still writes into the fixture's directory when the cleanup runs, and
  make the cleanup wait for it, or retry the removal with a bounded wait.
- No change to `src/land.ts` unless the cause lies there; in that case say so in the
  lane's closing commit.

## Definition of done

`node --test test/land.test.ts` passes 50 times in a row on the branch. The
commit says what wrote into the directory.

## Verification

```sh
for i in $(seq 50); do node --test test/land.test.ts >/dev/null || exit 1; done
./checks
```

## Non-goals

- Other slow or flaky tests.

## Surface delta

modified: `test/land.test.ts`, `LANES.md`

## Size

S
