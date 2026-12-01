# What thread-flow's exchange asks of loom

Status: proposed, 2026-11-30. This note records what the exchange model asks of loom. It is not
a spec; these become requirements only with tests and standard names.

Source: `../thread-flow/design/notes/2026-11-30-exchange.md`.

## The short version

Loom is the broker underneath a canonization loop. It hands out custody for producing candidates.
A canonizer makes a candidate canonical at the target's expected version. It does not merge, judge,
or decide value.

The current repo, branch, and land model is one adapter. It is not the broker.

Rail vocabulary is useful in prose — path, token, block, interlocking, signal — but it is not a
new requirement-id family.

## What the broker must hold

**A job names its target and base.**  
A job names an opaque target, the base version it starts from, an input reference, a runner, and
an optional gate. The broker does not interpret any of them.

**A result names its candidate.**  
A result names the candidate or artifact the runner produced, and the fence that produced it. A
canonizing job that names no candidate is incomplete.

**An offer is a time-bounded invitation.**  
An offer is not a lease. Many offers may exist for one job. A claim presents an offer token, and
the first accepted claim wins. A losing claim changes nothing and is not a failed attempt.

**A claim selects the work it can do.**  
A claim may select by runner, pool, or capability. An unfiltered claim is reserved for one
dispatcher. A pool must not claim work it cannot do.

**Cancel and supersede are terminal.**  
A cancel or supersede removes the lease and makes the job terminal. A later result is refused. The
runner adapter should stop the work and must record that it tried.

**Canonization is serial per target.**  
The canonizer takes a target lock and reads the target version before it applies. The target lock
and version are separate from the job lease and fence.

**Evidence is append-only and addressed by digest.**  
The store keeps the target, base, candidate, gate, gate version, evidence digest, tested version,
new version, outcome, and reason. The evidence payload lives outside the database and is addressed
by digest.

**A runner may have no workspace.**  
A runner may run for a long time and may have no checkout. It must heartbeat, or a supervisor must
heartbeat for it. It must be cancellable, or it must be reaped and recorded as such.

**A wait is a durable request.**  
A wait for external evidence is a request with an expiry and an escalation path, not a lease. It
must not hold a job lease open for a human response.

**The broker records; the gate judges.**  
The broker records evidence and outcome. It does not decide whether a candidate is admissible or
worth doing.

**One broker writer, one canonizer per target.**  
One store has one broker writer. One target has one canonizer at a time. A second dispatcher or a
second canonizer is a bug.

## What changes in the current model

| now | under the exchange |
|---|---|
| repo | target, opaque |
| task | input, pinned by digest or commit |
| agent | runner and its pool |
| finish gives only an outcome | result also names the candidate |
| claim takes any queued job | claim may present an offer and a filter |
| land is the gate and the merge | land is one git canonizer adapter |
| events.detail is a string | evidence is a record with a digest |
| no cancel | cancel and supersede are first-class |
| no offer | offers are durable and expire |
| no target version | the canonizer locks and checks the target version |
| no wait | external evidence has a durable request |

## What does not change

- the lease, fence, expiry, and reap rules
- one writer
- the append-only event log
- the cost ledger
- idempotent enqueue
- the rule that a late worker cannot write

## First implementation order

1. Generalise the job fields and add a candidate reference to the result.
2. Add a claim that presents an offer and selects a runner or capability.
3. Add cancel and supersede.
4. Add the canonization record and evidence digest.
5. Move land to a git canonizer adapter.
6. Add the durable wait for external evidence.

Each step needs a failing test before it lands.

## Open questions

1. Do offers live in the broker's store or in a separate dispatch store?
2. Is the target lock one row in the broker's database or a separate canonizer database?
3. Is evidence payload local or object storage?
4. Can one job have several candidates, or is a candidate a new job?
5. Does a canonical result need a human signature, or is the gate's evidence enough?
