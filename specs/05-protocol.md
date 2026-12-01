# The specification of the wire

**Reader.** Whoever writes the caller (the caller service, a script, a worker
shim). After reading, they can enqueue work, hold a lease, report a
result, and watch the fleet, without reading this repo's source.

MUST, MUST NOT, and SHOULD have the meaning RFC 2119 and RFC 8174 give them, and
stand only in requirements. Requirements start with their ids.

## Summary

A caller reaches the fleet over HTTP with JSON bodies. One door is small on
purpose: jobs in, custody out, an event log to catch up from. Nothing
in the wire names the caller's records; a caller may be any program.

The command line is the first caller, not a privileged one.

## 1. Words

| word | meaning here |
|---|---|
| door | the HTTP surface: `/jobs`, `/claim`, `/leases`, `/workers`, `/events` |
| caller | anything that speaks the door |
| report | one worker's statement about one job |
| cursor | an event sequence number a caller has already seen |

## 2. Requirements

### 2.1 Shape

**`WIRE-json`.** Every request and response body MUST be JSON. A field this
spec names MUST be named as written.

**`WIRE-status`.** The door MUST answer 200 for a reported outcome, 204 when a
claim finds nothing, 400 for a stale fence or a malformed request, and 404 for
an unknown job.

**`WIRE-unknown`.** A caller MUST be able to ignore an unknown response field
without failing.

### 2.2 Jobs

**`WIRE-enqueue`.** `POST /jobs` MUST accept `id`, `source`, `repo`, `base`,
`task`, `agent`, `priority`, and `max_attempts`, all optional but `repo`,
`task`, and `agent`. It MUST be idempotent on `id`.

**`WIRE-list`.** `GET /jobs?state=` MUST return the jobs in one state, `queued`
when none is named.

**`WIRE-show`.** `GET /jobs/{id}` MUST return one job or 404.

### 2.3 Custody

**`WIRE-claim`.** `POST /claim` MUST accept `worker`, `ttl_ms`, and
`max_per_repo`, and MUST return a job with its fence, or 204.

**`WIRE-heartbeat`.** `POST /jobs/{id}/heartbeat` MUST accept `fence` and
`ttl_ms` and MUST refuse a stale fence.

**`WIRE-start`.** `POST /jobs/{id}/start` MUST accept `fence` and MUST record
that the worker began.

**`WIRE-result`.** `POST /jobs/{id}/result` MUST accept `fence` and `outcome`,
where outcome is `succeeded` or `failed`, and MUST refuse a stale fence.

**`WIRE-cancel`.** `POST /jobs/{id}/cancel` MUST cancel a job that is not
terminal.

**`WIRE-fence`.** Every write about a running job MUST carry the fence. A
request without one MUST be refused.

### 2.4 Watching

**`WIRE-events`.** `GET /events?after=` MUST return events with a sequence
greater than the cursor, in order. A caller MAY poll from its last cursor.

**`WIRE-workers`.** `GET /workers` MUST return, per worker, the leases that
worker holds.

### 2.5 The seam with the caller

**`WIRE-independence`.** The door MUST NOT require the caller's records, its
schema, or its version.

**`WIRE-correlate`.** A caller MUST be able to use its own identifier as the
job id, so the two ledgers correlate without a lookup table.

> **Informative.** the caller owns *what* work exists and *who* does it. Loom
> owns *where* it runs and *whether the merged tree is green*. Neither needs to
> know the other's vocabulary for the seam to work: a job id, a fence, and an
> outcome are enough.

### 2.6 The third door: MCP

**`WIRE-mcp-wraps`.** The MCP door MUST be the same store as the HTTP door, not
a second implementation. A tool that has an HTTP route MUST make the same call,
with the same idempotency, as that route.

**`WIRE-mcp-read`.** The MCP door MUST expose reading of jobs, workers, events,
and capacity.

**`WIRE-mcp-write`.** The MCP door MAY enqueue, cancel, and requeue. It MUST
NOT land, merge, accept, or change the checks.

**`WIRE-mcp-noclaim`.** The MCP door MUST NOT claim a job. Custody belongs to
the daemon and the reaper; a third process that claimed would be a second
dispatcher.

**`WIRE-mcp-forbidden`.** The MCP door MUST refuse to start with a tool named
`land`, `merge`, `accept`, `set_checks`, or `delete_events`.

> **Informative.** The last requirement is enforced twice on purpose: an
> assertion at startup, and a handshake test that speaks the wire and restates
> the forbidden names without importing them. The second is the one that still
> works when the first is edited to agree with itself.

## 3. Informative

Push and pull are both allowed. A caller may enqueue when it has work and let
workers claim, or a worker may poll `/claim` on its own schedule. The fleet does
not care which, because a job is claimed at most once either way.
