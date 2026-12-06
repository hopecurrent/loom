# 03. Adapters: what makes one loom different from another

Status: accepted, 2026-12-05. Accepted by the owner.

A loom instance is defined by its adapters. The core (DFAs, decide, fence,
expiry) is the same for every instance. What changes is what counts as work,
how it is done, how it is judged, and where it is admitted to the canon.

## The adapter table

Every loom instance wires these adapters. A code loom and a design loom differ
only in the rightmost column.

| need | interface | design loom | code loom (today) |
|---|---|---|---|
| `Source` | `artifacts(target) → Artifact[]` | reads proposed ADRs, seam contracts, and spec changes from a branch or event stream | reads `plan/issues/*.md` with `approved:` front matter |
| `Clock` | `now() → number` | system clock (or test clock) | system clock |
| `Canon` | `head(ref)`, `checksAt(ref)`, `combine(base, candidate)`, `push(ref)` | reads design artifacts (ADRs, seam contracts, specs) for the gate to validate against; canonization writes accepted designs to `design/` and `specs/` | reads `.loom/checks` from the canonical commit; canonization is a git merge and push |
| `Custody` | `enqueue`, `claim`, `finish`, `reap`, `events` | SQLite or Durable Object | SQLite at `var/loom.db` |
| `Runner` | `run(request) → RunnerResult` | a design agent: the principal's design mode, a decider model for strategy choices, a specification writer | a coding agent: pi, claude, etc. |
| `Canonize` | `admit(candidate) → Admission` | writes accepted designs to the design tree; the canonization step (commit, merge, append) | git merge, run checks, push |
| `Ledger` | `add(row)` | records design-agent spend | records coding-agent spend |
| `Herald` | `send(subject, body)` | stdout, file, webhook, email | same |
| `Stage` | `provision(base)`, `run(cmd)`, `release(path)` | a checkout or sandbox for the design agent | a worktree for the coding agent |

## The adapter that changes the most: Gate

The gate is not a separate need — it is `Canon.checksAt(ref)` + `Canon.combine(base, candidate)` + `Canonize.admit(candidate)`. What changes between instances is what the checks *are*.

### Design loom gate: the engineering bar

The gate reads the engineering bar from the canonical commit (like the code
gate reads `.loom/checks`). It then validates the candidate against the bar.

The bar is a set of deterministic checks organized by dimension:

| dimension | example check |
|---|---|
| structural | crate X may not depend on crate Y |
| interface | every cross-crate dependency is behind a trait |
| measurability | every public I/O function carries `#[tracing::instrument]` |
| performance | every component declares its throughput bound |
| data domain | every error type implements `Error`; `unsafe` is justified |
| specification | every public item has a doc comment naming its invariants |

The bar is a file or a directory, read from the canonical commit, like
`.loom/checks` is today. It is deterministic — same bar + same candidate =
same verdict.

### Code loom gate: the repo's checks

Today's `.loom/checks` runs `cargo fmt --check`, `cargo nextest run`, etc. The
gate reads the checks from the canonical commit, runs them on the combined
tree, and admits only a tree that passes.

### The shape is the same

Both gates answer three questions:

1. **What is the bar?** — read a list of commands or rules from the canonical
   commit
2. **Does the candidate pass?** — run the bar against the candidate's content
3. **Is the canonical base still what it was?** — if not, retest

The content of the bar differs. The structure does not.

## How a loom instance is created

```typescript
const designLoom = createLoom({
  source: designSourceAdapter,
  canon: designCanonAdapter,
  canonize: designCanonizeAdapter,
  runner: designRunnerAdapter,
  // clock, custody, ledger, herald are the same adapters as the code loom
});

const codeLoom = createLoom({
  source: codeSourceAdapter,
  canon: codeCanonAdapter,
  canonize: codeCanonizeAdapter,
  runner: codeRunnerAdapter,
  // clock, custody, ledger, herald are the same adapters as the design loom
});
```

Two instances can share the `Custody`, `Ledger`, `Clock`, and `Herald` adapters.
They differ in what they process and how they judge it.

## What an adapter is not

An adapter is not a plug-in. It is not discovered at runtime. It is wired at
startup by the composition root (`createLoom`). The adapter's interface is the
contract; its implementation is whichever deployment needs it.

An adapter is not an agent. The `Runner` adapter calls an agent, but the
adapter itself is a deterministic bridge: it takes a stage, a command, and a
timeout, and returns a result. The agent on the stage may be model-backed; the
adapter is not.
