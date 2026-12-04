# Design

Loom turns a queue of task files into tested branches on `main`. It records what
each run cost and never lands a tree it did not build.

## Introduction and goals

The owner hands over a batch of tasks and reads one sentence at the end. Loom
does that on one machine, with no forge in the loop and no server to patch.

Goals:

- a task is a markdown brief, and a run is one agent in one worktree;
- a land merges `main` into a branch and runs the repository's own checks on the
  merged tree;
- every run writes a cost row;
- a red run or a red land is still a thread that has not landed: the next tick
  queues its next attempt, up to the thread's budget of attempts.

## Constraints

- The target repository owns its checks. Loom runs them and defines none.
- The store has one writer, and every write carries the fence its claim gave it.
- One lander at a time, and the lander never force-pushes.
- Node 24 runs the sources, with no build step.
- The Rust crates stay as the reference the TypeScript ports came from.

## Context and scope

Outside Loom sit the owner's terminal, a git remote, the agent command, and
the spec checkout at `spec/`.

Inside Loom live the core, the store, the runner, the lander, the thread record,
the tick, and the command line.

## Solution strategy

Loom uses ports and adapters. The core holds the rules and takes `now` as an
argument. An adapter supplies every need at the edge, so the behaviour below
never asks where a value came from.

| part | job | pattern |
| --- | --- | --- |
| core | states, fence, expiry, selection, the decision | pure functions |
| store | custody and the event log | one writer and one transaction |
| runner | one job in one worktree | child process in its own group, in a container |
| land | merge, test, push | one lock and one candidate |
| thread | one approved issue on one target, from approval to `main` | a pure transition and one transaction |
| tick | one pass of the timer: the view, `decide`, the actions | one lock, one action per transaction |
| command line | the only door today | thin adapter |

### Threat model

The trust boundaries are the agent subprocess, the target repository, the git
remote, and the spec checkout.

- A candidate that edits its own checks cannot land. `loom land` reads the checks
  from `main` and refuses a diff that touches a policy path.
- A stale write cannot change a row. The store compares the fence inside the
  write transaction.
- No secret reaches the public remote. `.githooks/pre-push` runs the org's
  sanitizer for the terms this desk must not publish, and GitHub push protection
  refuses a key or a token.
- A worker cannot write `main`. It holds no credential for the remote, and the
  lander pushes the only commit that moves `main`.
- A lock that expires mid-test cannot push. The lander rechecks the lock after
  the checks and before the push.

Today the design excludes more than one tenant, the MCP door, and a credential
that can push `main` from a worker.

## Building block view

| port | what the core needs | adapter today |
| --- | --- | --- |
| Jobs | durable, single-writer custody | SQLite at `var/loom.db` |
| Cost | one row per spend | the ledger tables |
| Clock | the current time as an argument | `Date.now` at the command line |
| Notify | one sentence out | a file under `var/sessions` |
| Repo | fetch, merge, read a file at a ref, push | the `git` command |
| Workspace | one directory per run | `var/worktrees/<id>` |
| Runner | a command in a checkout | `AGENT_CMD` |

## Runtime view

1. `loom enqueue` writes a queued job.
2. A worker, `bin/loom-worker`, claims the job, and the claim advances the fence.
3. The runner creates a worktree, runs `AGENT_CMD`, and writes a log.
4. A success leaves branch `job/<id>`. A failure is the thread's next attempt,
   queued by the tick and never by the run that failed.
5. `loom land` merges `main` into the branch and runs `.loom/checks` from `main`.
6. A green tree pushes to `main`. A red tree pushes nothing and records the
   failing check.
7. A timer calls `loom weaver tick --repo=NAME`, which reads the view, calls
   `decide`, and applies the actions in one pass: a thread opened, a job queued,
   a lease reaped, a thread parked, a candidate landed or removed.

### The decision

`src/core/decide.ts` exports `decide(view, now)`. It reads one `View` — the
approved issues, the threads, the jobs and leases, the target's `main` commit,
the day's spend and cap, and the allowed models — and returns the `Action`s the
next tick applies: `open-thread`, `enqueue`, `cancel`, `reap`, `land`, `park`,
`remove-worktree`, and `notify`. Each action names the ids it needs and one
line for a person.

The function is pure, with no clock, no store and no git: the caller builds the
view and passes `now`, so two calls with the same view return the same actions.
Today it returns none. The signals (0057 to 0061) are added one branch each.

The tick makes no decision of its own. It reads the stores into a view, calls
`decide`, applies each action in its own transaction, and prints what it did;
anything an action needs decided is decided here, where a test can call it.

There is no process that lives for a batch. `loom weaver tick` is the whole of
the loop: a timer outside loom calls it once, and that call takes the target's
tick lock, builds the view, decides, applies, and exits. The thread record
(`var/weaver.db`: one row per target and issue, with its `thread_events` log)
is the only state the loop keeps besides the jobs, the leases and the ledger.
The batch weaver's verbs and the fix loop's own store are gone; a red run is a
thread that has not landed, not a job a failing run queued.

## Deployment view

Today the owner's machine runs the broker, the runner, and the lander. The
durable state is one SQLite file and the git remote. `deploy/` holds a systemd
unit and a worker image for a Linux box. A sandbox would replace the runner
adapter and nothing else.

### Where the agent runs

The agent runs in a container, beside loom and not inside it. The runner spawns
one command and reads its result; that command is the deployment's agent
script, and `deploy/agent-container.sh` is the script that starts a container.
Loom learns nothing about the harness from it: no mount, no image and no
variable is loom's to decide.

The container holds only what the run needs. Its mounts are the worktree
read-write, the job's bare clone read-write, the worker's `auth.json` and
`settings.json` read-only, the spec checkout read-only, and `AGENT-RULES.md`
read-only. The desk's home, the owner's `~/.pi/agent`, and every other
repository on the desk reach it nowhere, and the only variables it gets are the
model, the thinking level, the git identity and the usage file's path.

The image is the deployment's, named by digest and never by tag, and
`deploy/worker.Dockerfile` builds it: Node 24, git, and pi at a pinned version,
with nothing copied from the desk. The container runtime is Colima on macOS.

A run ends with its container. `docker run` carries `--rm`, and a stop the
runner sends reaches the container as `docker stop loom-<job id>`, so a
cancelled, timed-out or over-budget run leaves neither a process nor a
container behind.

The agent's home inside the container is the image's, not the desk's: the
worker's agent directory is two files and not a directory that reaches the
owner's. `GETTING-STARTED.md` gives the build, the digest, the runtime and the
settings, and `test/container-smoke.test.ts` runs one real job through them
when the principal asks for it.

The container is not the whole sandbox. The threat model's other boundaries
stay where they were: the agent's write to `main` is refused by a credential it
does not hold, and a land is still one lock and one tested tree.

## Crosscutting concepts

- **The clock is an argument.** The core and the store take `now`. Only the
  command line reads the clock.
- **The fence.** Every write carries the fence its claim gave it, and the store
  refuses a stale one.
- **Policy paths.** A candidate may not edit `.loom/`, `.github/workflows/`, or
  `checks`. The lander refuses a diff that touches one.
- **Recording, not judging.** Loom records what ran and what it cost. It does
  not decide whether the work is good.

## Architecture decisions

- Read the checks from `main`, never from the candidate.
- Land the tree the checks saw. A moved `main` goes back through the merge.
- Keep one writer for the store. A second dispatcher is a bug.
- Keep the forge out of the owner's land. Contributors use pull requests, and
  the owner lands by lock.
- Record cost at the moment of spend, in integer micro-USD.

## Quality requirements

| quality goal | ISO/IEC 25010 | check |
| --- | --- | --- |
| a stale write changes nothing | security | `test/store.test.ts` |
| exactly one lander wins the lock | reliability | `test/land.test.ts` |
| a thread moves only by a legal transition | functional suitability | `test/thread.test.ts` |
| expiry is inclusive at `until` | functional suitability | `test/core.test.ts` |
| the brief gate refuses an incomplete file | maintainability | `test/issue.test.ts` |
| the public remote receives no secret | security | `.githooks/pre-push`, push protection |

## Risks and technical debt

| risk | likelihood | harm |
| --- | --- | --- |
| a lander dies during the push | low | a missing land, never a bad tree |
| the published history keeps a personal name | high | the push gate refuses a checkout push |
| the spec's tools change under this repo | medium | the bar changes without a commit here |
| `crates/` carries a proprietary header | medium | the licence claim and the public tree disagree |
| the agent writes outside its worktree | low | a dirty checkout and a confusing land |

## Glossary

- **brief**: the markdown file in `plan/issues/` that states what done means.
- **candidate**: a branch the lander tests for landing.
- **checks**: the commands in `.loom/checks`, read from `main`.
- **fence**: the number a writer must present, advanced on every change of
  custody.
- **land**: merge, test, and push one candidate under a lock.
- **lease**: one holder's claim on a job until a deadline.
- **run**: one claimed job, one worktree, one log, one ledger row.
