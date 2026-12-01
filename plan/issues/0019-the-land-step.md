---
id: 0019-the-land-step
priority: 30
blocked-by: [0007, 0009]
touches: [src/session.ts, src/main.ts, test/session.test.ts]
brief: plan/issues/0019-the-land-step.md
size: M
---
# The land step

A session ends with green branches and a sentence. Nothing moves `main` unless a
lander runs. Today the owner runs `loom land` by hand, because the command-line tool passes no
lander to the session.

## Seam

a green run and the one process that moves `main`

## What to build

- `main.ts` passes the session a lander. The lander pushes the candidate branch
  `job/<id>` to the remote with the dispatcher's credential, then calls `land()`
  on that branch.
- the lander runs one at a time, and the session records for each branch whether
  it landed, or the reason a land refused it and the check that failed.
- the sentence reads the record, so a batch says `3 landed` or names the branch
  that needs a decision.
- a session with no lander still records `needs a decision`, so the library
  default stays safe.

## Invariants

1. one land at a time
2. the sentence comes from state, never from a model
3. a refused land records its reason and the failing check

## Definition of done

A session of three green issues lands each branch by the lander, and
`loom session show` prints `3 landed`. A red land records a decision with the
reason. The worker process never runs the lander.

## Verification

`node --test test/session.test.ts` passes, with a new test where a fake lander
lands each clean run and the sentence counts them.
A real session on a scratch repository with `.loom/checks` lands a green branch
and records it in `var/land.db`.
`loom session show <id>` prints the sentence.

## Non-goals

- an agent that decides to land
- a change to the rules in `src/land.ts`
- the credential boundary, which is 0020
- hosted CI or a pull request path

## Surface delta

changed: `src/session.ts`, `src/main.ts`, `test/session.test.ts`

## Size

M
