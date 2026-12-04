---
id: 0047-decide
blocked-by: [0046-the-thread-record]
budget: 3
touches: [src/core/decide.ts, test/decide.test.ts, DESIGN.md]
brief: plan/issues/0047-decide.md
resolves: [runtime-unattended-run-conditions]
size: L
---
# One pure function reads the signals and decides

Amended: 0005-2026-12-03-no-large-issues.md—split into 0056 to 0061; this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

Part of the controller design the owner accepted on 2026-12-03
(`plan/amendments/0004-2026-12-03-the-controller.md`).

The canonization loop (`spec/docs/15`) lists ten signals that decide what
happens to a piece of work. Loom answers them in three files and leaves the
rest to a person. This brief puts every answer in one function that a test can
call.

## Seam

The core and the tick. The tick hands over what it read; the function says what
to do.

## What to build

`src/core/decide.ts` exports `decide(view, now)`, which returns a list of
actions. It imports nothing outside `src/core`, reads no clock, and calls no
store, git, or network.

The view holds:

- the approved issues for one target, as the `Approved` port returns them
- the threads for that target (0046)
- the broker's jobs and leases for those threads
- the target's current `main` commit
- today's spend in micro-USD, the day's cap, and the allowed models

The actions are `open-thread`, `enqueue`, `cancel`, `reap`, `land`, `park`,
`remove-worktree` and `notify`. Each carries the ids it needs and a one-line
reason.

One branch per signal:

| signal | the view shows | action |
|---|---|---|
| intent | an approved issue with no thread | `open-thread` |
| intent | the issue file's commit differs from the thread's input commit | `cancel` the live attempt, then `enqueue` from the new commit |
| value | a blocker's thread has not landed | none; the thread stays `waiting` |
| budget | the thread's spend or attempts reached its budget | `park`, with the number |
| cost | today's spend reached the day's cap | no `enqueue` this tick |
| liveness | a lease past its deadline | `reap` |
| runner | an attempt failed with the reason `configuration` or `over-budget` | `park`; no retry |
| gate | the gate refused the last land for `checks-failed` or `policy` | `enqueue` the next attempt, carrying the refusal |
| canon | the gate refused the last land for a conflict | `enqueue` the next attempt, naming the files |
| evidence | an attempt ended `succeeded` and names no candidate | `park` |
| owner | a thread whose issue is no longer approved | `cancel`, and `park` with that reason |
| done | a `candidate` thread whose head the gate has not tried on this `main` | `land` |
| done | a `landed` thread with a worktree | `remove-worktree` |

`decide` returns at most one `land` per call, for the oldest candidate
(`GATE-serial`). `DESIGN.md` gains this table and says that the tick decides
nothing.

## Invariants

Each holds at tier 4. `test/decide.test.ts` uses `fast-check` to generate views,
applies the returned actions to a small model of the stores, calls `decide`
again, and repeats.

1. An issue lands at most once.
2. A thread never has two live attempts.
3. A thread's attempts and spend never pass its budget.
4. No `enqueue` without an approved issue, and none on a model outside the
   allowed list.
5. No `enqueue` once today's spend has reached the cap.
6. Two calls with the same view return the same actions, and the view after
   those actions returns none.

Commit the seed and the number of runs, so a failure reproduces.

## Definition of done

`./checks` exits 0. `test/decide.test.ts` holds the six properties and one
example test per row of the table. A mutation of each branch (written in the
test file as a broken copy of `decide`) fails at least one property.

## Verification

```sh
./checks
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0047-decide.md
```

## Non-goals

- Applying an action. 0048.
- Reading the store, git, or the ledger. The tick builds the view.
- Offers, pools and waits (`design/exchange.md`).

## Surface delta

added: `src/core/decide.ts`, `test/decide.test.ts`

modified: `DESIGN.md`

## Size

L
