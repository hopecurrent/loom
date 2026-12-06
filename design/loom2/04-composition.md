# 04. Composition: chaining loom instances

Status: accepted, 2026-12-05. Accepted by the owner.

One loom instance's `admitted` output is the next loom instance's `Source`
input. The ladder is composition, not recursion.

## The chain

```
DESIGN LOOM                              CODE LOOM
─────────────                            ──────────

Source:    owner proposes a direction    Source:    accepted designs from the
           (a problem statement, a                design loom's admitted output
           "we need caching here")

Runner:    design agent produces a       Runner:    coding agent implements the
           proposal: an ADR, a seam                brief: writes code, tests
           contract, or a spec change

Gate:      engineering bar validates     Gate:      repo's checks validate the
           the design against the                  code against the bar
           structural and interface
           rules of the target repo

Canonize:  admits accepted designs       Canonize:  admits tested code
           into design/seams/,                     into the target repo's
           design/decisions/, specs/               canonical commit

Output:    admitted design artifacts     Output:    admitted code commits
           ↓
           becomes CODE LOOM's Source
```

## The artifact at the seam

The design loom produces design artifacts: ADRs, seam contracts, spec sections.
These are files in the target repository. The code loom's `Source` adapter
reads them — not from a branch, but from the canonical commit the design loom
admitted them to.

The artifact that crosses the seam is a **task brief**. The design loom doesn't
produce the task brief directly — that is the principal's task mode, which reads
an accepted design and produces a brief. But the design loom can own the step
where accepted designs become briefs, or that can be a separate pass.

Either way, the code loom's `Source` adapter receives:

```typescript
interface Artifact {
  id: string;           // the task brief's id
  task: string;         // path to the brief in the design tree
  target: string;       // the target repository
  blockedBy: string[];  // dependencies on other designs
  commit: string;       // the commit of the accepted design the brief rests on
  model: string;        // the model the task runs on (from the design's chosen strategy)
}
```

The code loom doesn't know it's reading output from a design loom. It just
reads `Artifact[]` from wherever the adapter says.

## Can a loom instance produce its own source?

Today, a loom instance explicitly does **not** approve its own work. The
`Source` adapter reads from the canonical commit (for the code loom) or from
the owner's proposal mechanism (for the design loom). A candidate that edits
its own source is refused by the gate (the bar is read from the canonical
commit, not from the candidate).

Composition (chaining) keeps this invariant: each instance's output is the
*next* instance's input, not its own. A design loom does not source its own
designs; a code loom does not source its own tasks. The direction is one-way.

## More than two rungs

The chain generalizes. As the engineering bar grows dimensions, each dimension
could have its own loom instance:

```
             design loom (structural) ──→ design loom (interface)
                                                    │
                                                    ▼
                                          design loom (measurability)
                                                    │
                                                    ▼
                                          design loom (performance)
                                                    │
                                                    ▼
                                              code loom
```

Or the dimensions could be parallel — one design loom instance runs all
dimensions in its gate, and the output is a single stream of accepted designs.

The difference is in the gate, not in the loom. A multi-dimensional gate is
still one gate — one `checksAt(ref)` that returns a list of checks across
dimensions. A chain of gates is multiple loom instances, each with its own
cadence and its own adapters.

## The tick doesn't chain; the adapters do

A loom instance's tick calls `decide(view, now)` and applies the resulting
actions. It does not know about the next or previous instance. What chains
instances is the adapter wiring:

- The design loom's `Canonize` adapter writes to a canonical location
- The code loom's `Source` adapter reads from that same location
- The two looms share nothing else — not `Custody`, not `Runner`, not `Ledger`

They could share `Custody` and `Ledger` if they run on the same machine. But the
contract is that they don't need to. A design loom could run on a laptop and a
code loom on a box; the seam is the canonical location their adapters agree on.

## What this means for the principal

The principal's gap-finding engine reads the whole tree — code, specs, designs
— and produces findings. Those findings are input to the design loom's
`Source` or `enqueue` path: a finding that says "this invariant has no
mechanism" becomes a design proposal.

The principal's design mode produces ADRs and seam contracts. The design
loom's `Runner` adapter could invoke the principal's design mode, or a
decider model, or both — the design loom only knows that it asked a runner
and got a result.

The principal's task mode produces task briefs from accepted designs.
This step could be inside the design loom (the design loom's final
canonization step produces briefs, not just designs) or between the two looms
(a separate process reads accepted designs and produces briefs).

The composition point is not a loom feature. It is an adapter choice.
