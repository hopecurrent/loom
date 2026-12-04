# Lanes

The work in progress, in one table. A row is one line; the brief is the doc.
A lane opens, starts and closes with a commit that changes its row
(`work-item-file-in-repo`).

| id | what it covers | whose | state | waits on | branch | doc |
|---|---|---|---|---|---|---|
| 0001 | scaffold, the checks, the CLI stub | session | done | — | main | `plan/issues/0001-scaffold-and-checks.md` |
| 0002 | the cost ledger: rates, rows, report, monthly CSV | session | done | — | main | `plan/issues/0002-cost-ledger.md` |
| 0003 | the fence rules, ported with their tests | session | done | — | main | `plan/issues/0003-port-the-fence.md` |
| 0004 | the store and the custody transaction | flax | done | — | main | `plan/issues/0004-store-and-custody.md` |
| 0005 | the broker CLI | session | done | 0004 | main | `plan/issues/0005-broker-cli.md` |
| 0006 | the runner: one job, one worktree, one log | session | done | — | main | `plan/issues/0006-runner.md` |
| 0007 | land: the pull request path, or the lock | session | done | — | main | `plan/issues/0007-land.md` |
| 0008 | the issue gate, local | session | done | — | main | `plan/issues/0008-issue-gate.md` |
| 0009 | the session: batch, concurrency, sentence | session | done | — | main | `plan/issues/0009-session.md` |
| 0010 | the fix loop: red to a new task | session | done | — | main | `plan/issues/0010-fix-loop.md` |
| 0017 | wire the fix loop into the run and land path | session | done | — | main | `plan/issues/0017-wire-the-fix-loop.md` |
| 0018 | a work area for the checks: a clone with the spec inside | session | done | — | main | `plan/issues/0018-checks-work-area.md` |
| 0019 | the land step: a session lands its green branches, one at a time | session | done | — | main | `plan/issues/0019-the-land-step.md` |
| 0020 | no credentials in the workspace: a run cannot reach the remote | session | done | — | main | `plan/issues/0020-no-credentials.md` |
| 0011 | measure the real repository | session | done | — | main | `plan/issues/0011-measure.md` |
| 0012 | build loom with loom | session | open | — | — | `plan/issues/0012-dogfood.md` |
| 0013 | the licence copy and the org settings | owner | open | — | — | `plan/issues/0013-go-public-safely.md` |
| 0021 | the vendor pages leave the tree and the notes cite their URLs | session | done | — | main | `plan/issues/0021-the-public-tree.md` |
| 0022 | push protection and the pre-push sanitizer own the secret scan | session | done | — | main | `plan/issues/0022-the-secret-scan-is-not-ours.md` |
| 0023 | the ledger row carries what the run reported it cost | session | done | — | main | `plan/issues/0023-the-row-carries-what-it-cost.md` |
| 0024 | amendments: a later file carries a change to an accepted issue, and a check holds the two halves together | session | done | — | main | `plan/AMENDMENTS.md` |
| 0025 | the plan says what is open: the table, the count, and the three doors | session | done | — | main | `plan/issues/0025-the-plan-says-what-is-open.md` |
| 0026 | the loop reports on itself: spec discovery, a run with no commit, and an unpriced row | session | done | — | main | `plan/amendments/0002-2026-12-01-an-unpriced-row-is-not-a-guess.md` |
| 0027 | a priced run: the row carries a price, and measurements.md carries the row's number | session | done | — | main | `plan/issues/0027-a-priced-run.md` |
| 0028 | a configuration error is not a failure: the fix loop answers work, not typos | session | done | — | main | `plan/issues/0028-a-configuration-error-is-not-a-failure.md` |
| 0029 | the ledger meets the bill: a month's estimate beside the provider's statement | session | open | — | — | `plan/issues/0029-the-ledger-meets-the-bill.md` |
| 0033 | the worker claims one job and runs it with the runner module; `loom` has no `run` verb | session | done | — | main | `plan/issues/0033-the-worker-claims-and-runs.md` |
| 0034 | cancel a job, and stop the run that holds it | session | done | — | main | `plan/issues/0034-cancel-a-job.md` |
| 0035 | loom keeps its state outside the source tree | session | waiting | 0042 | — | `plan/issues/0035-state-outside-the-tree.md` |
| 0036 | the agent runs in a container | session | waiting | 0034, 0035 | — | `plan/issues/0036-the-agent-runs-in-a-container.md` |
| 0037 | the Amended line passes the prose check | session | waiting | — | `job/0037` | `plan/issues/0037-the-amended-line-passes-the-prose-check.md` |
| 0038 | the land tests clean up after git finishes | session | open | — | — | `plan/issues/0038-the-land-test-cleans-up-after-git.md` |
| 0039 | the approved port, and its first adapter | session | in progress | — | job/0039 | `plan/issues/0039-the-approved-port.md` |
| 0040 | the weaver tick, one pass that a timer calls | session | waiting | 0039 | — | `plan/issues/0040-the-weaver-tick.md` |
| 0041 | a green fix lands | session | waiting | 0040 | — | `plan/issues/0041-a-green-fix-lands.md` |
| 0042 | spending caps for a run, a day, and the models allowed | session | waiting | 0034 | — | `plan/issues/0042-spending-caps.md` |
| 0043 | loom lands loom | session | in progress | — | job/0043 | `plan/issues/0043-loom-lands-loom.md` |
| 0044 | after a land, the worktree goes and a conflict heals | session | waiting | 0041 | — | `plan/issues/0044-after-a-land.md` |
| 0045 | the lander closes the lane, so no job edits this file | session | waiting | 0039 | — | `plan/issues/0045-the-lander-closes-the-lane.md` |
| 0014 | where a session works: a worktree, and a hook that refuses the primary one | session | done | none | main | `plan/issues/0014-where-a-session-works.md` |
| 0015 | the bar survives the desk: a lane row closes when its branch merges, and a run's work dir stays out of both | session | done | — | main | `plan/issues/0015-the-bar-survives-the-desk.md` |
| docs-workflow | The broker and canonizer model, and the proof bar | session | done | — | main | design/exchange.md |
| gate-hardening | the issue gate refuses the bypasses three review passes found | session | done | — | main | `plan/issues/0008-issue-gate.md` |
| bar | the checks are the bar, and the tree meets it with no accepted faults | session | done | — | main | `plan/PROTOCOL.md` |
| no-character | the lander stops requiring a character trailer | session | done | — | main | `plan/issues/0007-land.md` |
| forge | candidate to main is one port, with local git as an adapter | session | done | — | main | `design/needs.md` |

## How to read it

- **whose**: `session` means any character may take it; `owner` would mean a question
  only the owner answers. Nothing here is the owner's.
- **state**: `open`, `waiting`, `in progress`, `done`. A lane in `waiting` names
  the lanes it waits on.
- **branch**: named while in progress; `main` once merged.
- **doc**: the brief: the seam, what to build, invariants, mechanism by tier, steps.
