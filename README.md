# loom

A lease broker that runs the gate for agent work on a repository. It hands a job to one
worker, takes it back when the holder stops proving it is alive, records what
happened, and lands only what the merged tree proves green. Where the workers
run is a deployment choice: one machine, a sandbox fleet, or the laptop in front
of you. The code needs Node and a git remote.

The caller decides *what* work exists and *who* does it. Loom decides *where* it
runs, *how many* at once, *what happens when a worker dies*, and *whether the
tree it produced may land*. A caller should not know about worktrees, and Loom
should not learn the caller's vocabulary.

> **In development.** Version `0.0.x`. The broker, the store, the fence and the
> ledger run; the runner, the land and the session are the next lanes
> (`LANES.md`). Proprietary; see `LICENSE`.

## Parts

| part | where | its job |
|---|---|---|
| core | `src/core` | states, fence, expiry, selection. No IO and no clock: every rule takes `now`. |
| store | `src/store.ts` | the `Jobs` need and its SQLite adapter: the one transaction that takes custody. |
| command line | `bin/loom`, `src/cli.ts` | enqueue, claim, hold, done, fail, reap, leases, events. |
| ledger | `src/ledger.ts`, `src/cost.ts` | what a run cost, from the first dollar. |
| runner | `src/runner.ts` | one job, one worktree, one log, and the most one run may cost. |
| thread | `src/core/thread.ts`, `src/thread.ts` | one approved issue on one target, from approval to `main`. |
| needs | `design/needs.md` | what the core needs, and what supplies each one. |
| plan | `plan/` | the goal, the briefs, and the land protocol. `LANES.md` says what is open. |
| specs | `specs/` | the normative layer: what each requirement is. |

`design/` explains the shape and why. `research/` is the evidence behind it.

## What it is not

It is a **broker**. It hands out custody of a job, takes it back when the holder
stops proving it is alive, and records what happened. It is not an agent, it
never writes to a target repository except through a worker's own branch, and it
never decides whether work is good. Loom applies the target repository's own
checks; Loom applies them and does not define them.

Three words, used the same way everywhere below:

- the **checks** are the target repository's own check commands, in `.loom/checks`;
- the **gate** is the rule that only a merged tree that passed the checks may land;
- **loom runs the gate**. On a forge, the queue runs it and loom supplies the
  check; with no forge, `loom land` runs it behind a lock.

## The loop

```
enqueue ──▶ queued ──claim──▶ leased ──start──▶ running ──result──▶ succeeded | failed
                ▲                │
                └──── reap ──────┘   (lease expired: fence advances, attempt spent)
```

A **thread** is one approved issue on one target. A job is one attempt, a fix
is another attempt under another id, and a land is one branch; the thread holds
those together and is the record the owner's approval is about. A thread is in
one of six states: `waiting`, `ready`, `running`, `candidate`, `landed` or
`parked`. `landed` is terminal, and `parked` leaves only by a person's word.
Every move is one of the transitions in `src/core/thread.ts`; nothing else
writes a thread.

Each change of custody advances a **fence**. Every write a worker makes carries
the fence it was granted. A worker whose lease expired and whose job was handed
on presents a stale fence and is refused: that is the whole correctness story,
and it is why a slow worker cannot overwrite a newer attempt.

## The gate

A branch is green on the worker's tree, not on the tree it will land into. Ten workers start from one base, each lands something green, and
nobody has built the combination. The gate is the only thing that tests it: it
merges a candidate onto the current `main`, runs the repository's own checks in the
merged tree, and lands only if that merged tree is the tree the checks saw.

The checks belong to the target repository, in `.loom/checks`: one shell command per
line, `#` for a comment.

```
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo nextest run --workspace
```

Two rules make it safe to trust:

- the checks are read from `main`, so a candidate cannot widen its own acceptance;
- a landing re-merges and compares the tree, so a green candidate whose base
  moved is retested rather than landed;
- approval is policy: a diff that adds, removes or changes an `approved:` line
  under `plan/issues/` is refused, so a run cannot approve its own work.

The owner's approval is the only approval a run needs. An issue counts as
approved when its front matter, at `main`, holds `approved: YYYY-MM-DD`;
`loom approved --repo=PATH` prints one line per approved issue. Only a commit
made outside the gate can approve.

On a forge the same rules are the pull request and its required check; the land
protocol is in `plan/PROTOCOL.md`. A repository with no `.loom/checks` is never
landed: the gate will not invent one.

## Running it

```sh
./bin/loom enqueue --id=j1 --repo=app --task=specs/feature.md
./bin/loom claim   --worker=w1
./bin/loom hold    j1 --fence=1
./bin/loom done    j1 --fence=1
./bin/loom cancel  j1 --reason="the brief no longer matches the tree"
./bin/loom reap              # take back every expired lease; run on a timer
./bin/loom leases            # who holds what right now
./bin/loom events            # the append-only record
./bin/loom cost report       # what the month cost
./bin/loom approved --repo=. # the issues the owner approved, read from main
./bin/loom lanes             # one line per thread: state, attempts, spend
./bin/loom weaver tick --repo=app   # one pass: print and apply the next step
```

`loom weaver tick --repo=NAME` is one pass of a timer, for a deployment where no
process lives for long. It takes the target's tick lock (a tick that finds the
lock held exits 0), fetches the target's remote into its clone, builds the view
from the approved issues, the threads, the jobs and leases, the `main` commit,
the day's spend and the caps, and prints one line per action the next step
asks for. Each action is its own transaction, and the thread record is what it
writes. There is no batch weaver and no fix loop store left; the tick is the
whole loop.

A thread is one approved issue on one target, in one of six states, and
`var/weaver.db` is its record: one row per target and issue, with a
`thread_events` log beside it. A worker's failure is not a job another pass
queues; it is the thread's next attempt, taken by the tick when the view says
so.

`var/loom.db` is the store and `var/costs/` the monthly export; both live
beside the command (`design/runtime.md`). The HTTP door and the MCP door are
planned lanes, not present code: today the command line is the only door.

The checkout runs on Node 24 with no build step; the command is `./bin/loom`.
Run it from the checkout, because the PATH does not include it. Only the verbs
listed here exist today; `loom pr` and `loom serve` are work still to come, and
neither is a command yet. `loom` has no `run` verb: a worker is its own program,
`bin/loom-worker`, which claims one job and runs it.

### Where a worker runs

A worker names its own model and runs only the models the deployment allows.
`LOOM_MODELS_ALLOWED` is a comma-separated list of model ids, and it is
required: a worker started without it refuses to start and exits 2. A model
outside the list is refused, and so is a model with no rate in the rates table
(`src/prices.ts`), because a model loom cannot price cannot have a cap.

```sh
LOOM_MODELS_ALLOWED=deepseek/deepseek-v4.1-flash-1017 ./bin/loom-worker
```

`loom worker check` holds the same two rules, so a deployment can refuse a
worker before it spends a token.

A worker also stops at the day's cap. `LOOM_DAY_CAP_USD` is the most all runs
may cost in one UTC day, and it is required: a worker started without it refuses
to start and exits 2. Before each claim the worker sums the ledger's rows for the
current UTC day; at or over the cap it claims nothing, prints `day cap reached`,
and exits 3. With `--loop` it waits for the next UTC day and claims again.

```sh
LOOM_MODELS_ALLOWED=deepseek/deepseek-v4.1-flash-1017 LOOM_DAY_CAP_USD=25.00 ./bin/loom-worker
```

`loom worker day` prints the day's spend against the cap, and exits 3 at or over
it: that is the question the worker asks before a run, and a person can ask it
of the same ledger.

One run also stops at its own cap. `LOOM_RUN_CAP_USD` is the most one run may
cost, and it is required: a worker started without it refuses to start and
exits 2. At each hold the runner prices the run's usage file, the lines the
agent script appended as each reply arrived, and at or over the cap it stops
the agent with the stop it gives a stale fence: `SIGTERM` to the process group,
then `SIGKILL`. The run is `failed` with the reason `over-budget`, its ledger
row holds what it spent, and it queues no fix task: the next attempt would
start where this one stopped and pass the same cap.

```sh
LOOM_DAY_CAP_USD=25.00 LOOM_RUN_CAP_USD=0.50 ./bin/loom-worker
```

## Where to start

- `GETTING-STARTED.md`: install it, run the checks, and drive the broker.
- `plan/goal.md`: what the project is for, and what "done" means.
- `plan/PLAN.md`: the tasks that get it there; `LANES.md` says what is open.
- `plan/PROTOCOL.md`: how a task lands.
- `design/needs.md`: what the core needs and what supplies each one.
- `design/runtime.md`: what is durable, what is rebuilt, and what it loses.
- `specs/`: the normative layer; `research/`: the evidence.

## Checking

```sh
./checks                 # node --test, eslint and tsc --noEmit; the same checks CI runs
git config core.hooksPath .githooks   # once per clone
```

The owner lands by `loom land`, which merges a branch onto `main`, runs the checks
in the merged tree, and pushes under a lock. CI runs the same checks on every push
to `main`. The project does not require a pull request. `plan/PROTOCOL.md` has the rules that make landing safe.
