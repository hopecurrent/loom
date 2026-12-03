---
id: 0033-the-worker-claims-and-runs
blocked-by: []
budget: 3
touches: [bin/loom-worker, src/worker-main.ts, src/runner.ts, src/weaver.ts, test/worker-main.test.ts, test/broker.test.ts, test/fix.test.ts, AGENTS.md, README.md, DESIGN.md, GETTING-STARTED.md, LANES.md, plan/amendments/, plan/issues/0005-broker-cli.md, plan/issues/0006-runner.md, plan/issues/0009-session.md]
brief: plan/issues/0033-the-worker-claims-and-runs.md
resolves: [ISO-nomain, 0006-runner, 0023-the-row-carries-what-it-cost]
size: M
---
# The worker claims one job and runs it with the runner module

On 3 Dec the `run` verb left `loom`, `session` became `weaver`, and `beat` became
`hold`. A new bash script, `bin/loom-worker`, took the place of `loom run`. The
primary checkout holds that work without a commit (`43133f5` plus 20 changed and
13 untracked paths), and it stopped part way.

Measured on a scratch copy of that tree, with a fake agent that spends nothing:

| what | result |
|---|---|
| `./checks` | never ends: `test/fix.test.ts:585` waits on a run the weaver no longer starts |
| `test/broker.test.ts:36` | fails: it still calls `beat` |
| `eslint` | 3 unused names in `src/weaver.ts` (24, 31, 744) |
| a weaver's job, claimed by `bin/loom-worker` | fails: the script guesses the task path from the job id and the file does not exist; `var/agent.sh` would then start the model with no brief |
| the repository and the base | fixed in the script; the job's own `repo` and `base` are not read |
| the agent exits 1 after a commit | reported `succeeded`: `wait … \|\| true` discards the status |
| `loom land` from the script | always refused, `missing-branch`; the weaver lands the same branch a moment later |
| the agent's `HOME` | the desk's real home, not the per-run one (0020) |
| the ledger | no row: `LOOM_USAGE_FILE` is never set (0023) |
| `bin/loom-worker` | 7 lines name a home path that `.sanitize` refuses at push |

The runner module was not removed, only its verb. `src/runner.ts` still holds
`runnerCommand`, and its 11 tests pass. Called as it stands, with the same fake
agent, it uses the job's own repo, base and task, the home is per-run and
empty, it writes a priced ledger row, and the weaver lands the branch.

The cheapest mechanism that meets the need is the one already tested. The
worker is its own program, and its body is the runner module.

## Seam

`loom` and the worker program: what `loom` hands a worker, and what the worker
owes back.

## What to build

- `src/worker-main.ts`: the worker program's entry. It calls `runnerCommand`
  with its arguments and exits with its status. `src/main.ts` gains no verb and
  `loom run` stays out of the usage text.
- `bin/loom-worker`: changes directory to the checkout it lives in, runs
  `loom worker check`, then runs one job through `src/worker-main.ts`.
  - It names the model (`LOOM_MODEL`, default `deepseek/deepseek-v4.1-flash-1017`)
    and hands it to the agent in `AGENT_CMD`: `env LOOM_MODEL=… LOOM_THINKING=… <agent>`.
    The agent is `AGENT_CMD` when set, else `var/agent.sh` beside the checkout's `bin/`.
  - `--loop`: after each run it claims again. With an empty queue it waits
    `LOOM_IDLE_MS` (default 15000) and tries again.
  - No path under a home directory, no repository name, no task directory: the
    job carries its `repo`, `base` and `task`.
  - It does not call `loom land`. The weaver lands.
- A job whose `source` is `weaver:<id>` writes its ledger row with
  that id, so the weaver's sentence reports what its runs cost. `--session`
  still wins when given.
- The rename's leftovers: `test/broker.test.ts` says `hold`; `src/weaver.ts`
  loses its three unused names and the `run` dependency nothing calls.
- `test/fix.test.ts:585`, restated for the split. The test's injected `sleep`
  plays the worker: it claims one queued job, finishes it (`failed` for
  `0099-thing`, `succeeded` for `0098-fine`) and calls `healRun` for the failed
  one. The weaver heals the red land. Assert the same two fix jobs by source and
  two files in `var/fix`. No real timer.
- `plan/amendments/0003-2026-12-03-run-leaves-loom.md`, `affects: [0005, 0006, 0009]`,
  `owner: the owner`, `expires: 0033`, `status: closed` (the change is permanent
  and the `Amended:` lines are the catch-up; there is no deferral to expire).
  "What it says now", in these words:
  - `loom` hands out custody and runs the gate. It has no `run` verb. A worker
    is its own program, `bin/loom-worker`: it claims one job and runs it with
    the runner module. What a run may do does not change (0006, 0020, 0023).
  - `beat` is `hold`. The rule is the same: a hold at `until` is too late.
  - `session` is `weaver`. A weaver enqueues one job per issue, watches them,
    lands each green branch one at a time and says one sentence. It starts no
    run. It records `--concurrency` and does not enforce it. The owner starts
    as many workers as should run at once.
  Each of 0005, 0006 and 0009 gains its one `Amended:` line.
- The docs name the verbs that exist: `AGENTS.md` (lines 13, 36, 39, 42, 47, 92),
  `README.md` (24, 91, 105), `DESIGN.md` (86), `GETTING-STARTED.md` (17).
- `LANES.md`: one row for 0033, and the 0009 row keeps its text.

## Invariants

1. A worker runs the job it claimed, with the job's own repository, base, and
   task. (Tier 6: a named test. The script holds no default for any of the
   three, so there is nothing to fall back to.)
2. A run holds no credential for the remote, because its home is per-run and
   empty.
   (Tier 6: the test at `test/runner.test.ts:469`, now reached from the worker's
   entry.)
3. Every run writes one ledger row, and a weaver's run names its weaver.
   (Tier 6: a named test.)
4. The agent's exit status and its commits decide the outcome, never the script.
   (Tier 6: `test/runner.test.ts:276` and `:365`, reached from the worker's entry.)
5. The worker never lands; the weaver is the one lander. (Tier 6: the script names no `land`; a
   grep in the verification holds it.)
6. `loom` has no `run` verb. (Tier 6: a test that `loom run` exits 2 as an
   unknown command.)

Tier 6 holds each of these, and one desk with one owner needs no more.

## Mechanism, by tier

- Tier 6: `test/worker-main.test.ts`, with a fake agent and a temp repository,
  and two greps over `bin/loom-worker`.

## Steps

1. `git -C ~/hopecurrent/loom worktree add -b work/0033-the-worker-claims-and-runs ~/hopecurrent/loom-0033 main`, then `npm ci`.
2. Carry the 3 Dec work in from the primary checkout as found: the 20 tracked
   changes (`git -C ~/hopecurrent/loom diff HEAD | git apply`) and five
   untracked files (`src/weaver.ts`, `src/worker.ts`, `test/weaver.test.ts`,
   `test/worker.test.ts`, `bin/loom-worker`). Read the primary checkout; write
   nothing there. Leave its other untracked paths where they are.
3. This brief becomes `plan/issues/0033-the-worker-claims-and-runs.md`; add the
   `LANES.md` row before the first commit.
4. The entry and the script; then `test/worker-main.test.ts`.
5. Attribution, with its test.
6. The leftovers and the restated fix test.
7. The amendment, the three `Amended:` lines, the docs.
8. `./checks`.

Commit by kind under `../spec/WORKING.md`. Do not push, merge, or land.

## Definition of done

`./checks` exits 0 in the worktree. On the base it does not finish.

`test/worker-main.test.ts` passes. Its first three cases fail on the base:

- `bin/loom-worker`, with a fake agent, runs a job enqueued with its own repo,
  base and task: the log names that task, the home is under `var/homes/`,
  and the ledger holds one row for the run
- a job whose source is `weaver:w1` writes a row whose weaver is `w1`
- a fake agent that commits and exits 1 leaves the job `failed`

Two more hold on the base and must keep holding:

- `loom run` exits 2
- `bin/loom-worker` with nothing queued exits 0 and claims nothing

`grep -c '/Users/' bin/loom-worker` prints 0. On the base it prints 7.
`grep -cE '(loom|LOOM"?) +land' bin/loom-worker` prints 0. On the base it prints 1.

## Verification

```sh
./checks
node --test test/worker-main.test.ts
./bin/loom issue check plan/issues/0033-the-worker-claims-and-runs.md
./bin/loom amendment check plan/amendments/*.md
grep -c '/Users/' bin/loom-worker
grep -cE '(loom|LOOM"?) +land' bin/loom-worker
```

`./checks` proves the tree meets the bar again. The named test proves the worker
runs the job it claimed, isolated and recorded. The greps prove the script can
be pushed and that it does not land.

## Non-goals

- Stopping a worker mid-run. A worker that is killed leaves its agent running:
  the agent is in its own process group and nothing signals it. That is true of
  every run so far and stays true here. It is the next brief (a `cancel` verb,
  `specs/05-protocol.md` `WIRE-cancel`, and a refused hold that stops the agent).
- A worker that reaches `loom` only through the door (`WIRE-claim` returns the
  job, the result carries usage). That is the HTTP door's lane; `deploy/run-job.sh`
  is its shim.
- `var/agent.sh`, `var/worker.sb`, `var/agent/`: the deployment's, not the tree's.
- The live store, its six queued jobs, and the target repository's base branch.
- The briefs `0030`, `0031`, `0032` and the five links in the primary checkout's
  `plan/issues/`.

## Surface delta

added: `src/worker-main.ts`, `test/worker-main.test.ts`, `plan/amendments/0003-2026-12-03-run-leaves-loom.md`, `plan/issues/0033-the-worker-claims-and-runs.md`

modified: `bin/loom-worker`, `src/runner.ts`, `src/weaver.ts`, `test/broker.test.ts`, `test/fix.test.ts`, `AGENTS.md`, `README.md`, `DESIGN.md`, `GETTING-STARTED.md`, `LANES.md`, `plan/issues/0005-broker-cli.md`, `plan/issues/0006-runner.md`, `plan/issues/0009-session.md`

carried in unchanged from 3 Dec: `src/cli.ts`, `src/core/expiry.ts`, `src/cost.ts`, `src/issue.ts`, `src/ledger.ts`, `src/main.ts`, `src/prices.ts`, `src/store.ts`, `src/worker.ts`, `test/weaver.test.ts`, `test/worker.test.ts`, the other changed tests, and the removal of `src/session.ts` and `test/session.test.ts`

## Size

M
