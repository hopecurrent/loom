---
affects: [0005, 0006, 0009]
owner: the owner
expires: 0033
status: closed
---
# The run verb leaves loom

On 2026-12-03 the `run` verb left `loom`, `session` became `weaver`, and `beat`
became `hold`. `0033` finishes that change. The change is permanent: there is no
deferral to expire, and the `Amended:` line at the top of each issue is the
catch-up.

## What the tree said

The line numbers are those of commit `43133f5`, before the `Amended:` lines.

`plan/issues/0005-broker-cli.md`:

- line 18: "`loom enqueue|claim|beat|done|fail|reap|leases|events` all work
  against `var/loom.db`"
- line 21: "an end-to-end test runs enqueue → claim → beat → done and asserts
  the event log"

`plan/issues/0006-runner.md`:

- line 18: "`loom run` claims a job, creates `var/worktrees/<id>` from the job's
  base, and runs `AGENT_CMD` with an allowlisted environment"
- line 44, in the definition of done: "`loom run` claims a job, creates
  `var/worktrees/<id>` and runs `AGENT_CMD`."

`plan/issues/0009-session.md`:

- line 18: "`loom session start --issues a,b,c --concurrency 5 --deadline 4h`
  enqueues and runs"
- line 19: "concurrency is a semaphore; no more than N jobs run at once"
- line 20: "`loom session show <id>` prints the sentence: landed, failed with
  reason, needs a decision"
- line 44, in the definition of done: "`loom session start` enqueues one job per
  issue and runs at most `--concurrency`."

## What it says now

- `loom` hands out custody and runs the gate. It has no `run` verb. A worker
  is its own program, `bin/loom-worker`: it claims one job and runs it with
  the runner module. What a run may do does not change (0006, 0020, 0023).
- `beat` is `hold`. The rule is the same: a hold at `until` is too late.
- `session` is `weaver`. A weaver enqueues one job per issue, watches them,
  lands each green branch one at a time and says one sentence. It starts no
  run. It records `--concurrency` and does not enforce it. The owner starts
  as many workers as should run at once.

## What each issue does

- `0005`: nothing. This governs the verb's name: `beat` reads `hold`.
- `0006`: nothing. This governs who claims and runs: `bin/loom-worker`, with the
  runner module the issue built.
- `0009`: nothing. This governs the name, the files (`src/weaver.ts`,
  `var/weavers/`), and the two clauses that say a session runs jobs and limits
  how many run at once.
