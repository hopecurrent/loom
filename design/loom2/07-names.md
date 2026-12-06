# 07. Adapter names

Status: proposal, 2026-12-05. Not accepted.

The current adapter names describe one implementation, not the need. The law
and vote sketch shows the needs are generic. The names should be too.

## Proposed names

| current | proposed | what it is | why the name |
|---|---|---|---|
| `Approved` | `Source` | where work enters the loom | the source of artifacts — the origin, not the approval mechanism |
| `Repo` | `Canon` | the authoritative record | the canon — what's true now, what validates a change, how you try combining work with truth |
| `Jobs` | `Custody` | exclusive, fence-protected right to work | custody — the thing that hands out the right, tracks it, and takes it back |
| `Runner` | `Runner` | what does the work | runner is already generic — a code agent, a drafter, a voter |
| `Forge` | `Canonize` | commitment to the canon | canonize — the act of making accepted work part of the canon. "Forge" implies code (pull requests); "land" implies git. Canonize works for law, code, and votes. |
| `Workspace` | `Stage` | where work happens | stage — a desk, a booth, a sandbox, a checkout. The place work is performed. |
| `Cost` | `Ledger` | what was spent | ledger — already the word the codebase uses internally |
| `Clock` | `Clock` | time | unchanged |
| `Notify` | `Herald` | the message out | herald — announces results. "Notify" is the mechanism; the herald is the role. |

## The actions they name

The adapter is not the thing. The adapter is the bridge. The names above
describe what the *need* is, not what supplies it.

| need | core asks | adapter answers with |
|---|---|---|
| `Source` | `approved(target)` | `ApprovedIssue[]` |
| `Canon` | `head(ref)`, `checksAt(ref)`, `canonicalize(base, candidate)`, `push(ref)` | commits, checks, merged trees |
| `Custody` | `enqueue(job)`, `claim(worker, ttl)`, `finish(id, fence, outcome)`, `reap(now)` | jobs, leases, booleans |
| `Runner` | `run(request)` | `RunnerResult` |
| `Canonize` | `canonize(candidate)` | `CanonizeOutcome` |
| `Stage` | `create(base)`, `run(cmd)`, `free(path)` | paths, results |
| `Ledger` | `add(run)` | void |
| `Herald` | `send(subject, body)` | void |

## Which names to keep

`Clock` and `Runner` stay. `Clock` is the only name that can describe "now"
without sounding clever. `Runner` is already domain-neutral and the interface
has `run()`. No reason to rename them.

`Ledger` already exists internally (`src/ledger.ts`). It's a better name than
`Cost` because it describes the record, not the act. A ledger records; cost is
one column.

## Why `Canonize`

`Canonize` means "make canonical." It works across domains:

- code: the merge queue canonizes a pull request by making it the new `main`
- law: the parliament canonizes an amendment by incorporating it into the law text
- votes: the returning officer canonizes a ballot by adding it to the tally

The current name `Forge` implies making something from raw material — wrong.
Loom doesn't forge work; it admits it. `Land` implies git. `Seal` is shorter
but works less naturally for text domains (a law amendment is canonized, not
sealed). `Verdict` is passive — it names the answer, not the act.
