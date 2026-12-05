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
| 0035 | loom keeps its state outside the source tree | session | waiting | 0053 | — | `plan/issues/0035-state-outside-the-tree.md` |
| 0037 | the Amended line passes the prose check | session | done | — | main | `plan/issues/0037-the-amended-line-passes-the-prose-check.md` |
| 0038 | the land tests clean up after git finishes | session | open | — | — | `plan/issues/0038-the-land-test-cleans-up-after-git.md` |
| 0039 | the approved port, and its first adapter | session | done | — | main | `plan/issues/0039-the-approved-port.md` |
| 0043 | loom lands loom | session | done | — | main | `plan/issues/0043-loom-lands-loom.md` |
| 0046 | the thread record: one row per approved issue | session | done | — | main | `plan/issues/0046-the-thread-record.md` |
| 0050 | a worker runs only an allowed model | session | open | — | — | `plan/issues/0050-the-allowed-models.md` |
| 0051 | a worker claims nothing after the day's cap | session | waiting | 0050 | — | `plan/issues/0051-the-day-cap.md` |
| 0052 | a stopped run still records what it spent | session | done | — | withdrawn, 0076 | `plan/issues/0052-a-stopped-run-records-its-spend.md` |
| 0053 | a run stops when it passes its cap | session | waiting | 0076 | — | `plan/issues/0053-the-run-cap.md` |
| 0054 | the issue check refuses a large issue | session | done | — | main | `plan/issues/0054-the-issue-check-refuses-a-large-issue.md` |
| 0056 | decide takes a view and returns actions | session | done | — | main | `plan/issues/0056-decide-the-view-and-the-actions.md` |
| 0057 | decide opens a thread and starts it when its blockers land | session | done | — | main | `plan/issues/0057-decide-intent-and-value.md` |
| 0058 | decide parks at the budget and starts no run at the day's cap | session | done | — | main | `plan/issues/0058-decide-budget-and-cost.md` |
| 0059 | decide reaps a dead lease and parks a run that cannot work | session | done | — | main | `plan/issues/0059-decide-liveness-and-runner.md` |
| 0060 | decide retries a refused land and parks a green run with no candidate | session | done | — | main | `plan/issues/0060-decide-gate-canon-and-evidence.md` |
| 0061 | decide lands the oldest candidate and cleans up after it | session | done | — | main | `plan/issues/0061-decide-done-and-owner.md` |
| 0062 | the job names its input commit | session | waiting | 0053 | — | `plan/issues/0062-the-job-names-its-input-commit.md` |
| 0063 | the job names its model | session | waiting | 0062 | — | `plan/issues/0063-the-job-names-its-model.md` |
| 0064 | a green result names its branch and head | session | waiting | 0063 | — | `plan/issues/0064-a-result-names-its-candidate.md` |
| 0065 | the tick builds the view and prints what decide returns | session | waiting | 0061, 0064 | — | `plan/issues/0065-the-tick-reads-and-prints.md` |
| 0066 | the tick applies the actions that touch the queue | session | done | — | withdrawn, 0077 to 0079 | `plan/issues/0066-the-tick-applies-the-queue-actions.md` |
| 0067 | the tick lands a candidate and removes its worktree | session | waiting | 0079 | — | `plan/issues/0067-the-tick-lands.md` |
| 0068 | the batch weaver and the fix store leave | session | done | — | withdrawn, 0080 to 0083 | `plan/issues/0068-the-old-weaver-leaves.md` |
| 0069 | the docs show the timer that calls the tick | session | open | — | — | `plan/issues/0069-the-timer.md` |
| 0070 | the worker image holds Node, git, and pi | session | open | — | — | `plan/issues/0070-the-worker-image.md` |
| 0071 | the agent script starts a container with five mounts | session | waiting | 0070 | — | `plan/issues/0071-the-agent-script-starts-a-container.md` |
| 0072 | the container runs the pinned image and a short environment | session | waiting | 0071 | — | `plan/issues/0072-the-container-runs-a-pinned-image.md` |
| 0073 | a stop stops the container | session | waiting | 0072 | — | `plan/issues/0073-a-stop-stops-the-container.md` |
| 0074 | one real run in a container, and the docs for it | session | waiting | 0073 | — | `plan/issues/0074-one-real-run-in-a-container.md` |
| 0014 | where a session works: a worktree, and a hook that refuses the primary one | session | done | none | main | `plan/issues/0014-where-a-session-works.md` |
| 0015 | the bar survives the desk: a lane row closes when its branch merges, and a run's work dir stays out of both | session | done | — | main | `plan/issues/0015-the-bar-survives-the-desk.md` |
| 0075 | a test has a time limit | session | done | — | main | `plan/issues/0075-a-test-has-a-time-limit.md` |
| 0076 | the agent script reports each reply as it arrives | session | open | — | — | `plan/issues/0076-the-agent-script-reports-each-reply.md` |
| 0077 | the tick opens a thread and queues a job | session | waiting | 0065 | — | `plan/issues/0077-the-tick-opens-a-thread-and-queues-a-job.md` |
| 0078 | the tick cancels a job and reaps a lost lease | session | waiting | 0077 | — | `plan/issues/0078-the-tick-cancels-and-reaps.md` |
| 0079 | the tick parks a thread and tells the owner | session | waiting | 0078 | — | `plan/issues/0079-the-tick-parks-and-notifies.md` |
| 0080 | the batch weaver's verbs leave | session | waiting | 0067 | — | `plan/issues/0080-the-weaver-verbs-leave.md` |
| 0081 | the fix loop keeps no store of its own | session | waiting | 0067 | — | `plan/issues/0081-the-fix-loop-keeps-no-store.md` |
| 0082 | the worker queues no fix after a failed run | session | waiting | 0067 | — | `plan/issues/0082-the-worker-queues-no-fix.md` |
| 0083 | the docs name the tick and the thread record | session | waiting | 0067 | — | `plan/issues/0083-the-docs-name-the-tick.md` |
| 0084 | a run finds the worker's commit on whatever branch holds it | session | waiting | 0064 | — | `plan/issues/0084-a-run-finds-the-commit-on-any-branch.md` |
| 0085 | the reference agent script tells the worker to stay on its branch | session | waiting | 0076 | — | `plan/issues/0085-the-agent-script-forbids-a-new-branch.md` |
| 0086 | a candidate opens a store that main's schema made | session | waiting | 0064 | — | `plan/issues/0086-a-candidate-opens-the-store-main-made.md` |
| 0087 | the tick removes a landed job's branch from the remote | session | waiting | 0067 | — | `plan/issues/0087-the-tick-removes-a-landed-branch-from-the-remote.md` |
| 0088 | remove the home path from the timer file, and load the environment file | session | waiting | — | — | `plan/issues/0088-remove-home-path-from-timer-file.md` |
| 0089 | replace key-shaped placeholder strings in two tests | session | waiting | — | — | `plan/issues/0089-replace-key-shaped-test-strings.md` |
| 0090 | add `loom approve`: hand one approved issue to loom | session | waiting | — | — | `plan/issues/0090-add-loom-approve.md` |
| 0091 | the tick takes approvals from the thread store, not from a directory scan | session | waiting | 0090 | — | `plan/issues/0091-tick-takes-approvals-from-the-thread-store.md` |
| 0092 | add `loom withdraw`: take back an approval before it lands | session | waiting | 0090 | — | `plan/issues/0092-add-loom-withdraw.md` |
| 0093 | the GitHub forge adapter opens a pull request and removes the branch | session | waiting | — | — | `plan/issues/0093-github-forge-opens-a-pull-request.md` |
| 0094 | the GitHub forge adapter takes a pull request to a verdict | session | waiting | 0093 | — | `plan/issues/0094-github-forge-reads-the-verdict.md` |
| 0095 | the tick picks the forge adapter from `LOOM_FORGE` | session | done | — | withdrawn 2026-12-05 | `plan/issues/0095-tick-picks-the-forge-from-the-environment.md` |
| 0096 | start an approved issue once its blockers have landed | session | waiting | — | — | `plan/issues/0096-tick-starts-a-waiting-thread.md` |
| 0097 | set loom's version to 0.1.0 | session | waiting | — | — | `plan/issues/0097-set-the-version-to-0-1-0.md` |
| 0099 | update the base branch from the remote before each scheduler pass | session | done | — | main | `plan/issues/0099-update-the-base-branch-before-each-pass.md` |
| 0098 | charge a finished run's cost to its issue | session | done | — | main | `plan/issues/0098-charge-a-finished-run-to-its-issue.md` |
| 0100 | add `loom resume` to restart a stopped issue | session | done | — | withdrawn, 0100b | `plan/issues/0100-add-loom-resume.md` |
| 0100b | add `loom resume` to restart a stopped issue | session | done | — | main | `plan/issues/0100b-add-loom-resume.md` |
| 0101 | choose the merge step for each repository | session | done | — | main | `plan/issues/0101-choose-the-merge-step-for-each-repository.md` |
| 0102 | add an agent script that starts the pi agent | session | done | — | main | `plan/issues/0102-add-an-agent-script-for-pi.md` |
| 0103 | add a workflow that runs one job on a GitHub runner | session | done | — | main | `plan/issues/0103-add-a-workflow-that-runs-one-job.md` |
| 0104 | add an agent command that runs the job on GitHub | session | done | — | main | `plan/issues/0104-add-an-agent-command-that-runs-the-job-on-github.md` |
| 0105 | add a store method that writes a whole thread | session | waiting | — | — | `plan/issues/0105-write-a-whole-thread-to-the-store.md` |
| 0106 | add a way to open a thread store read-only | session | waiting | 0105 | — | `plan/issues/0106-open-a-thread-store-read-only.md` |
| 0107 | add a function that names the migration action for each status | session | waiting | 0106 | — | `plan/issues/0107-name-the-migration-action-for-each-status.md` |
| 0108 | add a function that plans a migration between two installs | session | waiting | 0107 | — | `plan/issues/0108-plan-a-migration.md` |
| 0109 | add a function that prints a migration plan | session | waiting | 0108 | — | `plan/issues/0109-print-a-migration-plan.md` |
| 0110 | add a function that writes a migration plan to two stores | session | waiting | 0109 | — | `plan/issues/0110-write-a-migration-plan-to-the-stores.md` |
| 0111 | add `loom migrate` to move issues from another install | session | waiting | 0110 | — | `plan/issues/0111-add-loom-migrate.md` |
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
