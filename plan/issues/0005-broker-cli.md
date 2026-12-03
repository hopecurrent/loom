---
id: 0005-broker-cli
priority: 50
blocked-by: [0004]
touches: [src/cli.ts, src/args.ts, bin/loom]
brief: plan/issues/0005-broker-cli.md
---
# Task: Broker CLI

Epic: `plan/goal.md`. The broker is usable from a terminal: enqueue, claim, heartbeat, finish, reap, inspect.

Amended: 0003-2026-12-03-run-leaves-loom.md—`beat` is `hold`; the rule is the same

## Seam

the terminal: what a person can ask the broker

## What to build

- `loom enqueue|claim|beat|done|fail|reap|leases|events` all work against `var/loom.db`
- every command prints one line a human can read and exits non-zero on a refused fence
- `loom reap` is safe to run repeatedly and from a timer
- an end-to-end test runs enqueue → claim → beat → done and asserts the event log

## Invariants

1. every command prints one line a person can read
2. a refused fence exits non-zero and names the fence
3. `loom reap` is safe to run on a timer

## Mechanism, by tier

- Tier 3: one module per command, no shared mutable state
- Tier 5: enqueue → claim → beat → done against a temp database
- Tier 6: a second claim after expiry is refused

## Steps

1. enqueue, claim, beat
2. done, fail, leases, events
3. reap, then the end-to-end test

## Definition of done

`loom enqueue|claim|beat|done|fail|reap|leases|events` all run against `var/loom.db`.
Each command prints one line and exits non-zero on a refused fence.
`loom reap` is safe to run twice.

## Verification

`node --test test/broker.test.ts test/cli.test.ts` passes.
Enqueue to claim to beat to done works in one transcript.
A stale fence exits non-zero and names the fence.

## Non-goals

- the HTTP door
- the MCP door
- a REPL

## Surface delta

new: `src/cli.ts`, `src/args.ts`
changed: `bin/loom`, `src/main.ts`

## Size

M
