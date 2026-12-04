---
id: 0075-a-test-has-a-time-limit
blocked-by: []
budget: 1
touches: [checks, package.json, test/checks-time-limit.test.ts, AGENTS.md]
brief: plan/issues/0075-a-test-has-a-time-limit.md
resolves: []
approved: 2026-12-04
size: S
---
# A test has a time limit

Accepted by the owner, 2026-12-04. Written by the principal.

On 3 Dec three small issues reached the 30-minute limit and landed no commit.
In each, a change broke a test that then never ended. `./checks` waited for it,
and the worker's own 15-minute limit on a command passed twice. With a limit of
45 seconds for each test, the same tree reports ten failures in 51 seconds.

## Seam

The checks and the test runner.

## What to build

- `./checks` and the `test` script in `package.json` pass
  `--test-timeout=60000` to `node --test`.
- `LOOM_TEST_TIMEOUT_MS` overrides the number.
- `AGENTS.md` says that a test has 60 seconds, and that a slow machine sets
  the variable.

## Definition of done

`./checks` exits 0. `test/checks-time-limit.test.ts` reads `checks` and
`package.json` and asserts that each `node --test` line carries the limit. The
case fails on the base.

## Verification

```sh
./checks
node --test test/checks-time-limit.test.ts
./bin/loom issue check plan/issues/0075-a-test-has-a-time-limit.md
```

## Non-goals

- Fixing a slow test.
- A limit on the whole of `./checks`.
- Editing `LANES.md`.

## Surface delta

added: `LOOM_TEST_TIMEOUT_MS`, `test/checks-time-limit.test.ts`

modified: `checks`, `package.json`, `AGENTS.md`

## Size

S
