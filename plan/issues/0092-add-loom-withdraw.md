---
id: 0092-add-loom-withdraw
blocked-by: [0090-add-loom-approve]
budget: 1
touches: [src/approve.ts, src/cli.ts, src/main.ts, specs/01-jobs.md, test/withdraw.test.ts]
brief: plan/issues/0092-add-loom-withdraw.md
resolves: []
approved: 2026-12-04
size: S
---
# Add `loom withdraw`: take back an approval before it lands

Accepted by the owner, 2026-12-04. Written by the principal.

Today the owner withdraws an approval by removing the `approved:` line, and
the scan then no longer sees it. Once the tick works from threads (0091), removing
the line stops nothing.

## Seam

The command line and the thread store's existing `park` transition.

## What to build

```
loom withdraw --repo=NAME --issue=ID --reason=TEXT
```

- It parks that thread with the reason, through the store's own transition.
- It refuses, with exit status 1 and a named cause, when no thread exists,
  when the thread has landed, and when the thread is `running` (the line
  says to cancel the job first).
- `specs/01-jobs.md` gains the rule `JOB-withdraw`.

## Definition of done

`./checks` exits 0. `test/withdraw.test.ts` is the one test file for
`JOB-withdraw`. It covers the park and the three refusals, and asserts that
`decide` returns no action for the withdrawn thread. It fails on the base.

## Verification

```sh
./checks
node --test test/withdraw.test.ts
./bin/loom issue check plan/issues/0092-add-loom-withdraw.md
```

## Non-goals

- A verb that releases a parked thread.
- Cancelling a running job.
- Editing `LANES.md`.

## Surface delta

added: `loom withdraw`, `test/withdraw.test.ts`, `JOB-withdraw`

modified: `src/approve.ts`, `src/cli.ts`, `src/main.ts`, `specs/01-jobs.md`

## Size

S
