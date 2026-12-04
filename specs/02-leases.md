# The specification of a lease

**Reader.** Whoever runs a worker, whoever writes the dispatcher, and whoever
changes this repo. After reading, they can hold a job, prove they are still
alive, and know exactly when their writes stop counting.

MUST, MUST NOT, and SHOULD have the meaning RFC 2119 and RFC 8174 give them, and
stand only in requirements. Requirements start with their ids.

## Summary

A lease is a worker's temporary right to work on one job. It has a deadline and
a fence. The worker proves it is alive by heartbeating before the deadline; the
fleet proves the worker is current by refusing any write that carries a stale
fence.

The fence is the point. If a worker dies and its job is handed to someone else,
the dead worker may wake up later, after a long compile, after a paused
container, and try to report. It must fail. A fence that only stops *new*
claims would still let a late writer overwrite a newer attempt.

## 1. Words

| word | meaning here |
|---|---|
| custody | the right to write a job's result |
| lease | a `job_id`, a `worker`, a `fence`, an `until` |
| fence | a monotonic integer identifying one attempt |
| ttl | how long a lease lasts from grant or from its last heartbeat |
| heartbeat | a request that moves a lease's deadline forward |
| reap | taking back every lease whose deadline has passed |
| stale | a fence lower than the job's current one |

## 2. Requirements

### 2.1 Granting

**`LEASE-one`.** At most one lease MUST exist per job at any time.

**`LEASE-grant`.** A claim MUST take a queued job, write its lease, set its
state to `leased`, and increment its attempts, in one transaction.

**`LEASE-ttl`.** A lease MUST have a deadline. The default ttl is 120 seconds
and MAY be set per claim.

**`LEASE-advance`.** Every change of custody MUST advance the job's fence:
a claim, a reap, and a cancel. The fence MUST be strictly increasing and MUST
NOT be reused.

### 2.2 Keeping

**`LEASE-heartbeat`.** A heartbeat MUST move the deadline to `now + ttl`, and
MUST be accepted only when it presents the job's current fence.

**`LEASE-expiry`.** A lease MUST be expired when `now >= until`. The boundary
is inclusive: at `until` the fleet may already be handing the job on.

**`LEASE-reap`.** A reap MUST take back every expired lease.

**`LEASE-requeue`.** A reaped job with attempts remaining MUST return to
`queued` with an advanced fence.

**`LEASE-lost`.** A reaped job with no attempts remaining MUST become `lost`
and MUST NOT be retried.

### 2.3 Writing

**`LEASE-guard`.** A write MUST be refused unless the fence it presents equals
the job's current fence and the job is in `leased` or `running`.

**`LEASE-stale`.** A refused write MUST change nothing and MUST NOT be recorded
as having happened.

**`LEASE-cancel`.** A cancel MUST remove the lease, and advance the fence, so
the worker holding it can no longer write: its next hold and its result are both
refused. The cancel itself MUST be refused, and MUST change no row, when the job
is already terminal.

### 2.4 One writer

**`LEASE-single`.** The store MUST have one dispatcher. Selection MAY read a
snapshot and take custody in a transaction; it MUST NOT be split across two
processes that each believe they own the queue.

> **Informative.** If the fleet ever needs more than one dispatcher, selection
> moves into SQL with `FOR UPDATE SKIP LOCKED` or an equivalent, and this
> requirement is replaced rather than relaxed.

## 3. Informative

Expiry plus an advancing fence is the same construction a distributed lock uses
with a fencing token. The rule exists because the failure it prevents (a late
worker's write landing over a newer attempt) is silent, intermittent, and
looks like flaky data rather than a bug.
