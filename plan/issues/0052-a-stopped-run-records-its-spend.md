---
id: 0052-a-stopped-run-records-its-spend
blocked-by: [0051-the-day-cap]
budget: 1
touches: [src/runner.ts, deploy/agent.sh, test/stopped-spend.test.ts, GETTING-STARTED.md]
brief: plan/issues/0052-a-stopped-run-records-its-spend.md
resolves: [runtime-unattended-run-conditions]
size: S
---
# A stopped run still records what it spent

Amended: 0007-2026-12-04-the-runner-already-reads-a-stopped-run.md—replaced by 0076; this issue does not run


On 3 Dec three runs ended by a timeout or a cancel. The ledger recorded $0 for
each. The agent's own files showed $0.49, $0.07, and $0.02. The deployment's
agent script writes the usage file only when the agent ends by itself, so the
day's cap cannot see a stopped run.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The runner and the agent command.

## What to build

- `deploy/agent.sh` is a reference agent script. It appends one line to the
  usage file for each model reply, while the run goes on.
- When a run ends for any cause, the runner prices the usage file's lines with
  the rates table and writes the ledger row. A timeout, a cancel, and a crash
  each count.
- `GETTING-STARTED.md` tells a deployment to copy the reference script.

## Definition of done

`./checks` exits 0. `test/stopped-spend.test.ts` runs a fake agent that appends two usage lines and then sleeps. One case stops it by timeout and one by cancel. Each asserts that the ledger row holds the price of both lines, and each fails on the base.

## Verification

```sh
./checks
node --test test/stopped-spend.test.ts
./bin/loom issue check plan/issues/0052-a-stopped-run-records-its-spend.md
```

## Non-goals

- Stopping a run for its cost (0053).
- Changing the live deployment's script. The principal does that with the owner's go.
- Editing `LANES.md`.

## Surface delta

added: `deploy/agent.sh`, `test/stopped-spend.test.ts`

modified: `src/runner.ts`, `GETTING-STARTED.md`

## Size

S
