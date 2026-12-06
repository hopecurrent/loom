# 02. Error taxonomy at each boundary

Status: accepted, 2026-12-05. Accepted by the owner.

Every adapter call can go wrong in one of four ways. The ways differ by **who
can fix them**, not by the error itself. The tick should apply what it can,
skip what it can't, and report both.

## The four categories

| category | what it is | who acts | DFA effect |
|---|---|---|---|
| **refused** | the call was valid but the state says no (stale fence, illegal transition, budget exhausted) | the caller retries or gives up | returned as value, no state change |
| **unavailable** | the adapter could not answer within its deadline (down, locked, timed out) | the tick retries on the next pass | thread stays in current state; lease may expire and get reaped |
| **invalid** | what was asked for makes no sense (malformed input, missing field) | fixed by whoever supplied the bad input | park the thread with reason; tell the owner |
| **fatal** | the adapter itself is broken (schema mismatch, binary missing) | the operator fixes the deployment | stop the tick for this target; do not pretend |

A refusal is normal — it means the system is working. A fence mismatch is
exactly that: the system detected a late writer and refused it. No alert, no
owner notification, no thread parked. The tick retries on the next pass.

An unavailable adapter is expected — a network partition, a locked file, a
process that hung. The tick logs it and moves to the next action. If the
partition persists past the lease timeout, the reaper reclaims custody and the
thread becomes `ready` for the next attempt.

An invalid input is a bug in the caller or a defect in the artifact. It does
not self-heal. The thread is parked with the reason, and the owner is told.

A fatal error is a deployment bug. The tick stops processing that target. The
tick does not crash — it stops one target's loop and continues others. The
operator fixes the adapter and restarts.

## The adapter error contracts

Every adapter call must state:

1. **what it must deliver** (return type)
2. **within what deadline** (milliseconds, or a derived value)
3. **which category each failure falls into**

| adapter | call | must deliver | deadline | refused | unavailable | invalid | fatal |
|---|---|---|---|---|---|---|---|
| `Source` | `artifacts(target)` | `Artifact[]` | 2s | — | adapter can't read; retry next tick | — | — |
| `Canon` | `head(ref)` | a commit string | 2s | ref does not exist | remote unreachable; retry next tick | — | git binary missing |
| `Canon` | `checksAt(ref)` | `string[]` | 2s | file does not exist at ref | same as above | — | same as above |
| `Canon` | `combine(base, candidate)` | canonical tree or conflict files | 60s | conflict (not an error — output names the files) | same as above | — | same as above |
| `Canon` | `push(ref)` | void | 10s | — | same as above | — | same as above |
| `Custody` | `enqueue(item)` | `WorkItem` | 5s | — | store locked/IO error | — | schema mismatch |
| `Custody` | `claim(worker, ttl)` | `Lease \| null` | 5s | — | same as above | — | same as above |
| `Custody` | `finish(id, fence, outcome)` | `boolean` (accepted) | 5s | stale fence → false | same as above | — | same as above |
| `Custody` | `reap(now)` | `number` (count reaped) | 5s | — | same as above | — | same as above |
| `Runner` | `run(request)` | `RunnerResult` | `request.timeoutMs` | — | timeout → result.killed; lease expires, reaper reclaims | `configuration` → parked; `over-budget` → parked | runner binary missing → fatal |
| `Canonize` | `admit(candidate)` | `Admission` | bar runtime + 30s | gate red → `admitted: false, reason: ...` | adapter unreachable → unavailable; retry next tick | — | canonize binary missing → fatal |
| `Ledger` | `add(row)` | void | 5s | — | store locked; log and continue | — | schema mismatch |
| `Herald` | `send(subject, body)` | void | 10s | — | adapter unreachable; log and continue | — | — |

## The dependency order of actions

`decide` produces a list of Actions. Not all actions depend on the same
adapters. The tick should attempt every action independently, so one
unavailable adapter does not block actions that do not need it.

| action | depends on | skip if unavailable |
|---|---|---|
| `open-thread` | `Custody` | yes |
| `enqueue` | `Custody` | yes |
| `cancel` | `Custody` | yes |
| `reap` | `Custody`, `Clock` | yes |
| `retry` (gate refusal) | `Custody` (to enqueue fix) | yes |
| `admit` | `Canon`, `Canonize` | yes; retry next tick |
| `park` | `Custody` (update thread) | yes |
| `clear-stage` | `Stage` | yes; retry next tick |
| `herald` | `Herald` | yes |

No action depends on more than one adapter that can be unavailable. The tick
applies them in dependency order: `reap` first (it expires leases the other
actions read), then `admit` (it changes the canonical commit), then everything
else.

## The adapter timeout contract

Every adapter call carries an explicit timeout. The tick is the caller; it
sets the timeout per call based on what is acceptable for an action that holds
the tick lock.

| adapter call | timeout | why this number |
|---|---|---|
| `Custody.*` | 5s | a single store write; under load it is still <100ms, but the ceiling guards a locked file from blocking the tick |
| `Canon.*` | 2–60s | reading the canon may need a network fetch or a disk read; the gate is serial and has no slower backup path |
| `Runner.run()` | `workItem.timeoutMs` | the work item's own deadline, not the tick's; the tick does not wait for it |
| `Canonize.admit()` | bar runtime + 30s | the bar's wall clock is known; the padding is for the admission step itself |
| `Herald.send()` | 10s | a notification that takes longer is probably a hung process; log and skip |

The tick lock has its own timeout: a tick that holds the lock longer than
`TICK_LOCK_TIMEOUT_MS` releases it and reports `unavailable` for every pending
action, so the next pass picks them up.

## What the error taxonomy is not

It is not a classification of every possible exception. It is the contract
between the adapter and the core. An adapter that throws an unclassified Error
is treated as `fatal` — it stops the tick for that target until an operator
classifies it.

A test that exercises the error contract for every adapter must:

- verify that a stale fence returns false (refused), not an exception
- verify that an adapter that does not respond within its deadline returns
  `unavailable` (a test clock advances past the deadline)
- verify that a malformed input parks the thread, not the tick (invalid)
- verify that a broken adapter (schema mismatch, missing binary) stops the tick
  for that target only (fatal)
