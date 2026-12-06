# 01. Core: what loom is, independent of work type

Status: accepted, 2026-12-05. Accepted by the owner.

Loom is a **work-processing engine** composed of three deterministic finite
automata and a pure decision function. It does not know what work is. It knows
about artifacts, states, transitions, and the adapters that supply the world.

## The generic artifact

A loom processes one kind of artifact. In the code loom the artifact is a task
brief. In the design loom it is a design proposal. The artifact has:

- an **identity** (a durable, external id)
- a **source** (a commit or snapshot that defines what the artifact says)
- a **bar to pass** — what must be true for the work to be admitted
- a set of **dependencies** — other artifacts it waits on

Loom's DFAs work on the artifact's *custody lifecycle* and its *admission*, not
its content. The content is the adapter's.

## The three DFAs

### Work DFA — custody

```
queued → leased → running → succeeded
                        → failed
                        → cancelled
                        → lost
```

States: 7, terminal: 4. Events: `enqueue`, `claim`, `start`, `finish`, `cancel`,
`reap`. The fence advances on every change of custody (claim and reap).
Predicates are pure: `isTerminal(state)`, `isClaimable(state)`,
`holdsCustody(state)`.

A work item is one attempt at one artifact. A work item is not the artifact; a
work item is "some worker tried this." The artifact (thread) survives failed
work items.

### Thread DFA — the artifact's story

```
waiting → ready → running → candidate → admitted
                                     → parked
                        ↗ retry     ↗ release
                 parked ←────────────
```

States: 6, terminal: 2 (`admitted`, `parked`). Every transition is a pure function
`(Thread, now, ...params) → ThreadResult = Thread | ThreadRefusal`.

A thread is one artifact's journey from sourcing to admission. It holds the
attempts, the spend, the budget, the candidate (a branch and head), and the
admitted commit. A thread that reaches `admitted` is done. A thread that reaches
`parked` stays there until a person's word (`release`) moves it back to `ready`.

The `parked` state is not failure. It is "a decision is needed." A run that
fails with `configuration` or `over-budget` is not retried by the loop because
another attempt would make the same mistake. The thread is parked and the
owner is told.

### Admission DFA — the verdict

```
queued → testing → passed → admitted
                         → rejected
```

States: 5, terminal: 2. A candidate is the thing a worker produced (branch +
head) that now goes through the gate. `nextStep(candidate, canon)` returns
`test`, `admit`, or `wait` based on whether the candidate has been tested at the
current canonical commit.

A passed candidate is admissible only while the canonical commit still matches
the commit it was tested on. If the canonical commit moved, `nextStep` says
`test` — the candidate goes back to the suite.

## The decision

`decide(view, now) → Action[]` is the pure function that reads all three DFAs
and produces the next actions: `open-thread`, `enqueue`, `cancel`, `reap`,
`retry`, `admit`, `park`, `clear-stage`, `herald`.

It is pure: same View + same now = same Actions. Two calls with the same
inputs produce the same outputs. It reads no clock, no store, and no network.
The caller builds the View and passes `now`.

## The needs

Eight interfaces, one per adapter. Every need is named in `src/needs/`. The
core never asks where a value came from.

| need | what it supplies | direction |
|---|---|---|
| `Source` | the artifacts to work on | in |
| `Clock` | `now()` | in |
| `Canon` | the authoritative record: head, rules at a ref, the canonical commit | in/out |
| `Custody` | exclusive, fence-protected right to work | in/out |
| `Runner` | one worker process on one stage | out |
| `Canonize` | admission to the canon | out |
| `Ledger` | one row per spend | out |
| `Herald` | one sentence out | out |

`createLoom({ source, clock, herald, ledger, custody, canon, canonize, stage, runner })`
returns the use cases. `src/core` stays pure.

## The canonical commit, not "main"

Loom reads the verdict from a canonical ref — the commit that defines what
"admitted" means. Today that ref is called `main`. But `main` is a git concept.

In general, the canonical commit is the one the adapter says it is. The adapter
may get it from `git rev-parse main`, from a custody chain, from a consensus
protocol, or from a content-addressed store. The core asks `Canon.head(canonical)`
and receives a commit. It does not know whether that commit came from a branch,
a DAG, or a ledger.

The same principle applies to checks. The gate asks `Canon.checksAt(ref)` —
"what validates a candidate at this canonical commit?" — and receives a list
of commands. It does not know whether those commands came from a file, from a
smart contract, or from a committee.

## Canonization, not "merge"

"Merging onto main" is one implementation of canonization: combine a branch
with the canonical base, test the result, and make the result canonical. But
canonization can be:

- a merge (git, and most forges)
- a fast-forward (linear history)
- a rebase (some workflows)
- an append to a content-addressed DAG
- a write to a custody chain
- a committee signature over a content hash

The interface says `Canonize.admit(candidate) → Admission`. The adapter
does canonization however the deployment requires. The core never says "merge."

## What this means for a design loom

A design loom processes design proposals instead of task briefs. Its DFAs are
identical. Its adapters change:

- `Source` reads design proposals from wherever they're proposed (a branch, a
  directory, an event stream)
- `Runner` invokes a design agent (the principal's design mode, or a decider
  model) instead of a coding agent
- `Canon` reads design artifacts (ADRs, seam contracts, specs) for the gate to
  validate against
- `Canonize` admits accepted designs into `design/seams/`, `design/decisions/`,
  `specs/`
- The gate (`checksAt`) runs the engineering bar instead of the repo's test
  suite

The core does not change. The adapters do.
