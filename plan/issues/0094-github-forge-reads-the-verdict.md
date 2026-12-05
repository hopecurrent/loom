---
id: 0094-github-forge-reads-the-verdict
blocked-by: []
budget: 1
touches: [src/forge-github.ts, src/forge.ts, src/tick.ts, specs/04-gate.md, test/forge-github-land.test.ts]
brief: plan/issues/0094-github-forge-reads-the-verdict.md
resolves: []
approved: 2026-12-04
size: S
---
# Make the GitHub forge adapter take a pull request to a verdict or answer not yet

Issue 0093 was this issue's blocker. It landed on 2026-12-04, before the released copy had a store, so the released copy has no record of it. The blocker list is empty for that reason.

Accepted by the owner, 2026-12-04. Written by the principal.

`GitHubForge.land` throws (0093). GitHub's check takes minutes and a tick is
one pass, so `land` needs an answer the local adapter never gives, which is "not yet".

## Seam

The forge port, and the one place the tick applies a `land`
(`src/tick.ts:699`). `src/core/decide.ts` does not change.

## What to build

- `LandOutcome` gains `pending?: boolean`. The local adapter never sets it.
- `GitHubForge.land`, in this order:
  1. It refuses a candidate whose diff against the base changes a policy path
     or an `approved:` line. It uses the lander's own two checks
     (`POLICY_PATHS` at `src/land.ts:40`, `approvalsChanged` at `:379`) and
     opens no second copy of them. The answer is `landed: false` with the
     reason `policy`.
  2. It arms auto-merge on the pull request, with `gh pr merge --auto
     --rebase`. A pull request armed already is not an error.
  3. It reads the pull request's state with `gh pr view --json`.
     When the pull request has merged, the answer is `landed: true`. When a
     check failed, or the pull request closed without a merge, the answer is
     `landed: false` with the reason `checks-failed` and the pull request's
     URL. Otherwise the answer is `landed: false, pending: true`.
- The tick, on a pending answer, writes no land record, and moves no thread.
  It prints one line that says the pull request is waiting.
- `specs/04-gate.md` gains the rule `GATE-github-verdict`.

## Invariants

- A pending answer uses no attempt and writes no land record, so the next
  tick offers the same candidate again. (Held by the test.)
- A candidate that changes `checks`, `.loom/`, `.github/workflows/`, or an
  `approved:` line never has auto-merge armed. (Held by the test: the
  stand-in `gh` records no `merge` call.)

## Definition of done

`./checks` exits 0. `test/forge-github-land.test.ts` is the one test file for
`GATE-github-verdict`. A stand-in `gh` answers from a file the test writes.
It covers the two invariants and the three states: merged, failed, pending.
It fails on the base.

## Verification

```sh
./checks
node --test test/forge-github-land.test.ts
./bin/loom issue check plan/issues/0094-github-forge-reads-the-verdict.md
```

## Non-goals

- Choosing the adapter in the tick (0095).
- A merge queue.
- GitHub's branch settings. The principal sets them, on the owner's word.
- Editing `LANES.md`.

## Surface delta

added: `LandOutcome.pending`, `test/forge-github-land.test.ts`,
`GATE-github-verdict`

modified: `src/forge-github.ts`, `src/forge.ts`, `src/tick.ts`,
`specs/04-gate.md`

## Size

S
