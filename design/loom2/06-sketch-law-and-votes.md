# 06. Sketch: loom adapted to law and elections

Status: sketch, 2026-12-05. Not accepted — exploration. Shows loom's
adapter boundaries through two non-code scenarios: a book club's law
amendments and its officer elections. The DFAs do not change; the adapters do.

## Scenario A: the book club's law

The Canonical Book Club has a constitution and a growing body of bylaws. Any
member may propose an amendment. A proposed amendment must pass the bar (it
must not contradict the constitution, it must be under 200 words, it must name
the bylaw it amends). If it passes, it is admitted to the law.

### Adapters

| adapter | law version |
|---|---|
| **Canon** | `head(canon)`: the current law text, as a single markdown file at a ref. `checksAt(ref)`: the constitution's rules (contradiction check, word count, must-reference rule). `combine(base, candidate)`: merge the amendment into the law text — detect conflicts (two amendments to the same bylaw) and conflict zones (overlapping text). `push(ref)`: publish the amended law. |
| **Stage** | `provision(base)`: a clerk's desk — a copy of the current law, ready to annotate. `run(cmd)`: the clerk drafts the amendment. `release(path)`: the desk is cleared. |
| **Custody** | `enqueue(item)`: a drafted amendment enters the queue. `claim`: a reviewer claims it. `finish(id, fence, outcome)`: the reviewer reports — `succeeded` means the amendment is ready for the bar; `failed` means it needs redrafting. `reap`: a reviewer who stopped reading loses custody. |

### What "combine" means

Two amendments that touch the same bylaw conflict. The conflict is returned
as text ranges. The amendment's sponsor resolves the conflict by redrafting
(a new attempt, same thread). This is the same shape as `combine(base, candidate) → conflict`
in the code loom — the conflict is output, not an error.

### What the gate runs

```
CON-law-amends: amendment must cite the bylaw it amends (BYLAW-<id>)
CON-law-length: amendment body ≤ 200 words
CON-law-contradiction: amendment must not contradict the constitution's
  articles (checked by a deterministic diff of rights/obligations)
```

The constitution is the bar — read from the canonical commit, run on the
candidate (the proposed amended law text).

## Scenario B: the book club's elections

The club elects officers annually. Any member may nominate a candidate. Each
member may vote once per office. The bar ensures one vote per member, valid
candidates, and a quorum. The election closes when all votes are in or the
deadline passes.

### Adapters

| adapter | election version |
|---|---|
| **Canon** | `head(canon)`: the current vote tally — `{office: {candidate: count}}`. `checksAt(ref)`: the election rules (one-vote-per-member, candidate eligibility, quorum threshold). `combine(base, candidate)`: add the candidate's vote to the tally; detect double-vote (same member, same office) — returns conflict, not an error. `push(ref)`: publish the updated tally. |
| **Stage** | `provision(base)`: a voting booth — a copy of the ballot (tally + rules). `run(cmd)`: the voter marks their ballot. `release(path)`: the booth is closed. |
| **Custody** | `enqueue(item)`: a ballot enters the queue. `claim`: a booth opens for that voter. `finish(id, fence, outcome)`: the voter casts (`succeeded`) or abstains/spoils (`failed`). `reap`: a voter who left the booth without casting loses the booth; someone else may claim it (next attempt). |

### What "combine" means

Each vote appends to the tally. Two votes for the same office do not conflict
unless they're from the same member. A "combine" is just addition. The canonical
base advances by one vote at a time (serialized by the gate, same as code
admissions).

### What the gate runs

```
VOTE-eligible: the candidate named is on the approved candidate list
VOTE-once: the voter has not already voted for this office
VOTE-quorum: when the deadline passes, the tally must have ≥ quorum votes
VOTE-deadline: after the election closes, no new votes are accepted
```

The candidate list and the quorum threshold are read from the canonical commit
(the election rules). The gate does not decide the winner — it validates the
election. The winner is a read of the tally after the gate closes the election.

## What doesn't change

The three DFAs:

- **Work DFA**: queued → leased → running → succeeded/failed/cancelled/lost
  — same transitions. A ballot is a work item. An amendment is a work item. The
  fence prevents double-casting and double-amending.
- **Thread DFA**: waiting → ready → running → candidate → admitted/parked
  — same transitions. An amendment that passes is admitted. An amendment that
  conflicts goes back to ready (redraft). A ballot that conflicts (double-vote)
  is parked with reason.
- **Admission DFA**: queued → testing → passed → admitted/rejected
  — same transitions. `nextStep(candidate, canon)` checks whether the
  candidate was tested at the current canonical commit (the law, the tally).
  If the law moved (another amendment admitted first), retest. If the tally
  moved (another vote counted), retest.

`decide(view, now)` is the same function. No change to any function in
`src/core/`.

The error contract (02-errors.md) holds:

- `refused`: double-vote, stale amendment, fence mismatch — caller retries
- `unavailable`: tally book locked, law text unreachable — tick retries
- `invalid`: amendment names no bylaw, ballot names no office — parked
- `fatal`: tally book corrupted — operator fixes

## Why this exercise matters

It proves that the DFAs and the adapter contracts are **not** about code.
They're about custody, verification, canonization, and a verdict — whether
the artifact is a code change, a law amendment, or a ballot. The adapters
treat the artifact's content as opaque; the gate makes it legible.

The same `createLoom(...)` call, with different adapters, runs a book club's
legislative process, its electoral process, or a codebase's CI pipeline.
The core does not know which.
