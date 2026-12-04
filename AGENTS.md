# Read this before touching anything

Loom is the machine layer for agent work on a repository. It hands out custody
of a job, takes it back when the holder stops proving it is alive, records what
happened, and lands only a merged tree that passed the repository's checks.

## The parts

| part | where | its job |
|---|---|---|
| core | `src/core` | states, fences, expiry, selection order. No IO and no clock: every rule takes `now`. |
| store | `src/store.ts`, `src/schema.sql` | the `Jobs` need and its SQLite adapter: the one transaction that takes custody, the event log. One writer. |
| command line | `bin/loom`, `src/cli.ts` | enqueue, claim, hold, done, fail, reap, leases, events. |
| runner | `src/runner.ts` | one job, one worktree, one log. The file holds the local adapter, a child process; the adapter returns what the agent reported, and the use case writes it in the run's one ledger row. |
| forge | `src/forge.ts` | candidate to `main` on whatever hosts the gate: local git behind a port, a hosted forge later. |
| ledger | `src/ledger.ts`, `src/cost.ts` | what a run cost. |
| thread | `src/core/thread.ts`, `src/thread.ts` | one approved issue on one target, from approval to `main`: six states, legal transitions, and the `thread_events` log. |
| deploy | `deploy/` | systemd unit, worker image, the shim a worker runs. |
| bench | `bench/` | what one tree costs here, and mutants sharded on one box. The sizing decision, not the fleet. |
| crates | `crates/` | the Rust loom was ported from: `loom-core` and `loom-store` are ported, `loom` is not. Not in the checks; removed when the last port lands. |
| needs | `design/needs.md` | what the core needs and what supplies it. The code is a core with injected needs; a box is one adapter set. |
| plan | `plan/` | the goal, the briefs, and the protocol. `plan/goal.md` is what done means; `plan/issues/` holds one work item each. |
| lanes | `LANES.md` | the work in progress, one row per lane: who, state, what it waits on, branch, brief. |
| research | `research/` | the evidence behind the plan: hosting, model cost, sessions, integration, vendor roles. Not normative. |
| references | `references/` | external documents only, dated; plus `repos.md`, the pinned reference implementations. |

`specs/` says what each part must do and is the normative layer. `design/`
explains the shape and why. `plan/` says what to build next and in what order;
`research/` is why. Keep those jobs separate.

## Commands

```sh
./checks                             # node --test, eslint and tsc --noEmit; the only check
./bin/loom enqueue --id=ID --repo=NAME --task=PATH
./bin/loom claim --worker=NAME
./bin/loom hold  ID --fence=N
./bin/loom done  ID --fence=N
./bin/loom cancel ID [--reason=TEXT]
./bin/loom reap
./bin/loom-worker [--loop]         # a worker: claim one job and run it
./bin/loom land <branch>          # the gate: read main, test the merge, push it
./bin/loom issue check FILE...
./bin/loom approved --repo=PATH   # the issues the owner approved, read from main
./bin/loom weaver tick --repo=NAME   # one pass of the timer: print and apply the step
./bin/loom cost report
./bin/loom lanes [--repo=NAME]    # one line per thread
```

`./bin/loom` runs from the checkout, because the PATH does not include it. The
verbs are `enqueue`, `claim`, `hold`, `done`, `fail`, `cancel`, `reap`, `leases`, `events`,
`land`, `issue check`, `amendment check`, `approved`, `lanes`, `weaver`, `worker check`, and
`cost`.
`loom` has no `run` verb: a worker is its own program, `bin/loom-worker`, which
claims one job and runs it with the runner module. `pr`, `serve`, and the MCP
door are work still to come, and none is a lane yet.

The HTTP door and the MCP door are work still to come, and neither is a lane yet;
today the command line is the only door.

The tick is the whole of the work's loop: `loom weaver tick --repo=NAME` is one
pass that a timer outside loom calls. It takes the target's tick lock, fetches
the remote, builds the view from the approved issues, the threads, the jobs and
leases, the `main` commit, the day's spend and the caps, calls `decide`, and
applies each action in its own transaction. There is no batch weaver and no fix
loop store: the thread record (`var/weaver.db`) is the one row per target and
issue, with its `thread_events` log, and a failure is a thread's next attempt,
not a job queued by the run that failed. `crates/` holds the Rust the TypeScript is ported from and is not in
the checks.

`plan/PROTOCOL.md` states the gate. Today `./checks` and
`.github/workflows/checks.yml` are its proof. The lander reads a target
repository's `.loom/checks` and runs its commands. The case the protocol exists for is
the test repository where two branches pass alone and fail together.

The MCP door is work still to come, and not a lane yet. Its handshake will start the real process, list
the tools, and fail if a forbidden one exists; the rule that no tool lands is
already in `specs/05-protocol.md`, and it holds whoever implements the door.

## Where you work

Work in the worktree loom started you in, and commit on its current branch.
Do not make a branch, switch to another one, push, or merge. Loom made the
worktree and the branch for this job, and it reads your commit from that
branch.

Run `npm ci` once if `node_modules/` is missing. `./checks` needs `eslint` and
`tsc` from it.

A session that works by hand, with no job from loom, follows "Working by hand"
in `CONTRIBUTING.md`.

## Rules of this repo

- **The fence is the invariant.** Every write a worker makes carries the fence
  it was granted, and is refused unless it matches the job's current fence.
  Every change of custody (a claim or a reap) advances it. Do not "fix" a
  stale-work rejection by accepting the write; that turns a lost attempt into a
  silent overwrite.
- **A thread moves only by a legal transition.** A thread is one approved
  issue on one target, in one of six states: `waiting`, `ready`, `running`,
  `candidate`, `landed`, `parked`. `landed` is terminal; `parked` leaves only by
  a person's word. Every transition is a pure function in `src/core/thread.ts`
  that takes `now` and returns the next thread or a named refusal, and every
  write in `src/thread.ts` goes through one, in one transaction, with one
  `thread_events` row. A write and its event commit together or not at all.
- **Expiry is inclusive.** At `until` the fleet may already have handed the job
  on. A hold exactly at `until` is too late.
- **Approval is the owner's, and it lives on `main`.** An issue counts as
  approved when its front matter holds `approved: YYYY-MM-DD`, read from
  `main`'s commit and never from the working tree (`src/approved.ts`). The
  lander refuses, with reason `policy`, a diff that adds, removes or changes an
  `approved:` line under `plan/issues/`: only a commit made outside the gate
  approves.
- **Loom records; it does not judge.** It records that a job succeeded and
  what checks ran. It does not decide the checks or accept a decision.
  Loom runs the gate by running the target repository's own check command.
- **Loom does not run agents.** Custody, the gate, and the ledger belong to
  loom. An agent runs behind a sandbox that has its own verbs, and loom calls a
  need and reads a result (`design/needs.md`: `Runner` is "the agent harness.
  Loom never learns what it is"). `src/runner.ts` holds the local adapter, a
  child process on the desk, and `deploy/run-job.sh` holds the shim that reports
  from wherever the agent actually ran. A change that teaches loom a harness's
  tool, protocol, or command line sits at the wrong layer.
- **Usage comes from whoever ran the agent.** The result carries what the run
  cost, and the party that ran the agent fills it: the local adapter reads it
  from the child, and the shim posts it with the result. Loom sums what arrives
  into the one row it writes. It never measures, estimates, or prices there.
- **A stop is a `SIGTERM` first.** When the store refuses a hold, or the
  timeout passes, the runner stops the agent's process group with `SIGTERM` and
  sends `SIGKILL` after `LOOM_STOP_GRACE_MS` (default 10000) if it is still
  there. The agent gets the chance to clean up. The run's ledger row is written
  either way; the fence is what refuses its result.
- **An accepted issue is a baseline.** A later change lands as a dated amendment
  in `plan/amendments/`, which names the issues it touches, and each of those
  names it back in one line at the top (`plan/AMENDMENTS.md`). Editing an
  accepted brief rewrites what the owner accepted; an amendment keeps the old
  claim, the reason it moved, and the expiry that ends the deferral.
- **No tool lands.** The MCP door may read, enqueue, cancel, and requeue. A
  `land`, `merge`, `accept`, or `set_bar` tool is a bug, whatever the argument
  for adding it. The MCP door is not a lane yet; when it exists, its handshake
  fails if a tool that lands appears.
- **The MCP door never claims.** Custody belongs to the daemon and the reaper.
  Two anything-that-claims is two dispatchers.
- **The checks are read from `main`.** Not from the merged tree, and not from
  the candidate. A candidate that can change its own checks grades itself.
- **Land the tree you tested.** Landing re-merges and compares the resulting
  tree to `tested_tree`. If they differ, the candidate goes back to the suite.
  Do not weaken this to "the merge succeeded": a moved base is exactly the
  case this catches.
- **Serial landing.** One candidate per step. Batching makes a failure
  ambiguous; speculation is the throughput answer, not batching.
- **A test has a time limit.** `./checks` and the `test` script run `node --test`
  with `--test-timeout=60000`, so a test that never ends fails rather than
  taking the whole run with it. A slow machine sets `LOOM_TEST_TIMEOUT_MS` to
  raise the limit.
- **The clock is an argument.** `src/core` and `src/store.ts` never read the
  clock; every rule takes `now`. Only the command line passes `Date.now()`. This
  is what lets expiry be tested without sleeping.
- **One dispatcher, one writer.** Selection happens against a snapshot, then the
  claim is taken in a transaction. Two dispatchers on one store is a
  bug, not a deployment; if we ever need it, selection moves into SQL with
  `SKIP LOCKED` and `specs/02-leases.md` gains a requirement.
- **A new rule comes with a failing test.** The lease rules are the hard part
  of this repo; a change to them without a test that fails first is a rewrite.
- **The org's rules are referenced, not restated.** Writing, commits and hooks
  follow `../spec/WORKING.md` (`W-` and `G-` families) and
  `../spec/docs/09-technical-writing-standards.md`; `.githooks/README.md` says which
  copy is canonical. This file holds only what is this repository's own.

- **No invented vocabulary.** Do not coin an acronym, framework, protocol, taxonomy, or named
  pattern unless the task explicitly asks for one. Use the field's standard term; describe it in
  ordinary words when none exists. A new name or framework is a question for the owner, not a
  deliverable.

- **No secrets in the tree, ever.** The repository is public. Keys live in the
  environment, the provider's secret store, or a job-scoped token. It never lives
  in a file, a fixture, a log, or a commit. Two gates own the check, and
  `./checks` holds no secret scan of its own:
  - `.githooks/pre-push` runs the org's sanitizer over the tree and the history
    against `.sanitize`, before a push.
  - GitHub push protection refuses a key or a token at the push.

  A key committed by mistake stays in the history. Rotate the key, then scrub the
  history.

- **No writes to a target.** Loom clones, branches `job/<id>`, and lands through
  the gate. It never force-pushes, and a worker never holds a credential that
  can write `main`.
