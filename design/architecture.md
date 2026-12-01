# Architecture

Status: seed, 2026-11-28. Arc42-lite: only the sections that earn their place.

## 1. Goals and constraints

Loom exists so that one person with a queue of already-thought-through changes
is not limited by one laptop. The work arrives faster than one machine can
build and test it; the fleet's job is to turn a queue into validated branches
without ever landing a tree nobody built.

Constraints that shaped it:

- **The target repositories are Linux-testable.** That, not the hardware, is
  what makes a Linux fleet a cheap and dense choice.
- **Some targets are not.** macOS and iOS builds are bursty and bound to Apple
  hardware; they stay on the release path and out of the fleet.
- **The work is bursty.** Ten workers for a day, then none for a week. Whichever
  substrate, it must not charge for the idle hours: a rented box does not, and
  per-second sandboxes do not.
- **A single person owns the checks.** The gate applies them; it does not
  define them.
- **The caller already exists.** A queue dispatches tasks to agents. It must not
  be rebuilt to talk to Loom, and Loom must not learn its vocabulary.

## 2. Context and scope

Outside Loom:

- the caller, over HTTP
- one model provider per agent, reached by the worker
- one git remote, holding the object store and the `job/*` namespace
- one object store bucket for the compile cache
- the operating system: cgroups, the clock, the file system

Inside Loom:

- the door: `/jobs`, `/claim`, `/leases`, `/workers`, `/events` (HTTP comes
  later; today the command line is the door)
- the store: jobs, leases, events
- the dispatcher: selection, claims, the reaper
- the worker shim: worktree, cache, agent, report
- the gate: candidates, merged-tree checks, landing

## 3. Building blocks

| part | job | state |
|---|---|---|
| core | states, fences, expiry, selection order, no IO | built |
| store | SQLite schema, the custody transaction, the event log | built |
| door | the command line | built; HTTP planned |
| worker shim | worktree, target dir, cache, sandbox, agent, report | specified |
| gate | candidate queue, merged-tree suite, serial landing | specified |

## 4. Runtime

```
caller ──POST /jobs──▶ store ──queued
                          │
                dispatcher│ claim (fence +1)
                          ▼
                        leased ──shim: worktree, target, cache──▶ agent
                          │                                        │
              heartbeat ◀─┘                                        │
                          │◀────────── result {fence, outcome} ───┘
                          ▼
                   succeeded ──▶ gate: merge onto main, run the checks ──▶ land
```

The reaper runs on a timer and is the only thing that takes custody away. It is
also the only other place the fence advances, which is what makes a late report
impossible rather than merely unlikely.

## 4b. Where it runs

See `design/runtime.md`: the durable state is one SQLite file and the git
remote; the deployment (a laptop, one box, or a sandbox fleet) changes where
the broker and the worktrees live, not what is safe.

## 5. Crosscutting

**Time.** The clock is an argument to every rule. `loom-core` and `loom-store`
never read it; the binary does. Expiry is tested without sleeping.

**Fences.** One mechanism covers three failures: a dead worker, a paused
container, and a duplicated claim. It is cheaper to have one and not need it
than to debug the day it is needed.

**Authority.** Loom records evidence. It never decides whether a change is
good. The checks belong to the target repository, and the gate only applies them.

## 6. Decisions

A decision is recorded when it has a cost someone would otherwise pay twice: a
reversal, a rejected alternative, or a rule the gate enforces. None has earned
that yet; the briefs in `plan/issues/` carry what was chosen and why.

## 7. Risks

- **Disk, not CPU.** Ten worktrees and target directories of a large Rust
  repository is the real capacity limit. Measure it before trusting a core
  count.
- **The gate becomes the bottleneck.** Serial landing is correct and slow. The
  answer is speculation, not batching; see `specs/04-gate.md`.
- **The shim becomes the agent's second runtime.** It must stay a thin
  supervisor: it prepares, runs one command, and reports. Rules about tools and
  permissions belong to the agent, not here.
