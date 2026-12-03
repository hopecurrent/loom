---
id: 0009-session
priority: 80
blocked-by: [0006, 0008]
touches: [src/session.ts, var/sessions/]
brief: plan/issues/0009-session.md
---
# Task: Session: batch, concurrency, sentence

Epic: `plan/goal.md`. The unit the owner says out loud: N issues, a deadline, an ETA, one sentence at the end.

Amended: 0003-2026-12-03-run-leaves-loom.md—`session` is `weaver`; it starts no run and does not enforce `--concurrency`

## Seam

the owner's sentence: many tasks, one answer

## What to build

- `loom session start --issues a,b,c --concurrency 5 --deadline 4h` enqueues and runs
- concurrency is a semaphore; no more than N jobs run at once
- `loom session show <id>` prints the sentence: landed, failed with reason, needs a decision
- on close, the sentence is appended to `var/sessions/<id>.md` and, if `NOTIFY_CMD` is set, handed to it
- a ledger row per run and one session total

## Invariants

1. no more than N runs at once
2. the sentence is generated from state, never composed by a model
3. a session closes exactly once

## Mechanism, by tier

- Tier 3: the semaphore is one counter in one place
- Tier 5: three fake issues produce the expected sentence
- Tier 6: a session with a missing issue refuses to start

## Steps

1. the session record
2. the semaphore and ETA
3. the sentence and the hook

## Definition of done

`loom session start` enqueues one job per issue and runs at most `--concurrency`.
`loom session show` prints the sentence from state.
A session closes once and appends the sentence to `var/sessions/<id>.md`.
One ledger row per run and one session total.

## Verification

`node --test test/session.test.ts` passes.
`no more than N runs at once` records the peak.
A missing issue refuses to start before it writes anything.

## Non-goals

- landing from a session
- a model-written sentence
- a second dispatcher

## Surface delta

new: `src/session.ts`, `test/session.test.ts`
changed: `src/cli.ts`, `src/main.ts`

## Size

M
