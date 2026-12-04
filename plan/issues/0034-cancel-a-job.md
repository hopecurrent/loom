---
id: 0034-cancel-a-job
blocked-by: []
budget: 2
touches: [src/store.ts, src/cli.ts, src/main.ts, src/runner.ts, test/store.test.ts, test/cli.test.ts, test/runner.test.ts, README.md, AGENTS.md, LANES.md]
brief: plan/issues/0034-cancel-a-job.md
resolves: [WIRE-cancel]
size: S
---
# Cancel a job, and stop the run that holds it

Accepted by the owner, 2026-12-03. Written by the principal.

The store has a `cancelled` state and no way to reach it. Six jobs from 2 Dec
sit `queued` against briefs that no longer match the tree, and a worker claims
the oldest first. A run also cannot stop early: the runner kills an agent only
at its timeout, with `SIGKILL`, so the agent gets no chance to clean up.

## Seam

The store and the runner. `loom cancel` changes custody; the runner learns of it
at its next hold and stops its agent.

## What to build

- `loom cancel ID [--reason=TEXT]`. In one transaction, a job in `queued`,
  `leased` or `running` becomes `cancelled`. Its fence advances and its lease
  ends. One `cancelled` event records the reason. Exit 0.
- `loom cancel` refuses a job already in a terminal state with exit 1, naming
  its state. An unknown id exits 1. A missing id exits 2.
- `Jobs` gains `cancel(id, reason, now)`, returning what happened.
- When the store refuses a hold, the runner stops the agent: `SIGTERM` to its process
  group, then `SIGKILL` after `LOOM_STOP_GRACE_MS` (default 10000). The timeout
  uses the same two steps. The log says which happened.
- After a cancel, the fence refuses the runner's `finish`, as it refuses any
  stale write. The runner still writes the run's ledger row: the run spent money.
- `README.md` and `AGENTS.md` list the verb.

## Invariants

1. A cancelled job never runs again and never lands. (Tier 6: a named test
   claims, cancels, and asserts that `claim` and `finish` both refuse.)
2. A second cancel of the same job refuses and changes no row.
   (Tier 6: a test compares the row bytes.)
3. A cancel reaches a running agent within one hold interval plus the grace.
   (Tier 6: a test with a fake agent that traps `SIGTERM` and writes a file.)
4. A run stopped this way still writes one ledger row. (Tier 6: a named test.)

## Definition of done

`./checks` exits 0. The new tests in `test/store.test.ts`, `test/cli.test.ts`
and `test/runner.test.ts` fail on the base and pass on the branch:

- no worker claims a cancelled job; a second cancel refuses
- a leased job cancelled refuses its worker's `hold` and `finish`
- a fake agent that traps `SIGTERM` writes its file when `loom cancel` takes its job,
  and the run's ledger row exists
- `loom cancel` exit codes: 0, 1 for a terminal or unknown job, 2 for no id

## Verification

```sh
./checks
node --test test/store.test.ts test/cli.test.ts test/runner.test.ts
./bin/loom issue check plan/issues/0034-cancel-a-job.md
```

## Non-goals

- The HTTP door's `POST /jobs/{id}/cancel`. The verb and the store method are
  what the door calls later.
- Cancelling the six live jobs. The principal does that after this lands, with
  the owner's go.
- Containers. 0036 stops a containerized agent through the same `SIGTERM`.
- Requeue.

## Surface delta

added: the `cancel` verb, `Jobs.cancel`, `LOOM_STOP_GRACE_MS`

modified: `src/store.ts`, `src/cli.ts`, `src/main.ts`, `src/runner.ts`, the three test files, `README.md`, `AGENTS.md`, `LANES.md`

## Size

S
