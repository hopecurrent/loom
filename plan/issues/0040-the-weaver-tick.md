---
id: 0040-the-weaver-tick
blocked-by: [0039-the-approved-port]
budget: 3
touches: [src/weaver.ts, src/main.ts, test/tick.test.ts, README.md, AGENTS.md, DESIGN.md, LANES.md]
brief: plan/issues/0040-the-weaver-tick.md
resolves: [LEASE-reap, GATE-serial]
size: L
---
# The weaver tick, one pass that a timer calls

Amended: 0004-2026-12-03-the-controller.md—0048 builds the tick on the thread record and `decide`; this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

A weaver today is one long command. It enqueues a batch, polls until the batch
settles, and exits; a weaver that dies cannot resume. Nothing reaps, and nothing
brings the clone up to date before a run. Loom must also run where no process
lives for long, so the loop cannot be a daemon.

The owner's question, 2026-12-03: is the weaver the cron? The answer this brief
builds is that the timer stays outside loom and the weaver becomes the step the
timer calls. A timer (launchd on the desk, a cron trigger on a serverless host)
runs `loom weaver tick`. One tick reads the state, makes each change that is
due, and exits. All state lives in the stores, so the next tick continues where
this one stopped.

## Seam

The timer and loom. The timer supplies the moment; the tick does one pass.

## What to build

`loom weaver tick --repo=NAME [--base=main]` does these steps in order, then
exits:

1. Take the tick lock for the repository. A second tick that finds the lock
   held exits 0 and changes nothing.
2. Reap expired leases.
3. Fetch the repository's remote into its clone, so `base` names the remote's
   current commit.
4. Read the approved issues through the `Approved` port (0039).
5. Enqueue each approved issue that is ready and has no job yet. The job id is
   the issue id, the priority is the issue's, and the source is `weaver:tick`.
   An issue is ready when every `blocked-by` id has a lane row on `main` whose
   state is `done`.
6. For each job in `succeeded` that has not landed, submit and land it, one at
   a time, through the forge. A refused land goes to the fix loop as today.
7. Print one line per change, and nothing when nothing changed.

The clock stays an argument. `loom weaver start` and `show` keep working.

## Invariants

1. A tick is safe to repeat. Two ticks in a row with no change between them
   write nothing. (Tier 6: a test compares the stores' bytes.)
2. Two ticks never overlap. (Tier 6: a test holds the lock and runs a tick.)
3. An issue runs once. (Tier 6: a test ticks three times and counts jobs.)
4. A blocked issue waits. (Tier 6: a test with a blocker whose row is `open`.)
5. A tick lands one candidate at a time. (Tier 6: `GATE-serial`, by a test with
   two green jobs.)

## Definition of done

`./checks` exits 0. `test/tick.test.ts` passes with a fake `Approved` adapter, a
fake agent and a temporary repository, and each case fails on the base:

- an approved, ready issue gets one job; a second tick adds none
- a blocked issue gets no job until its blocker's row says `done`
- a green job lands on the next tick, and `main` moves
- an expired lease returns to the queue on the next tick
- a held lock makes the tick exit 0 with no change

`DESIGN.md` says that the timer lives outside loom.

## Verification

```sh
./checks
node --test test/tick.test.ts
./bin/loom issue check plan/issues/0040-the-weaver-tick.md
```

## Non-goals

- Installing a timer. The deployment does that.
- Starting workers. A worker stays its own program.
- Landing a green fix job (0041). Removing worktrees (0044).

## Surface delta

added: the `weaver tick` verb, the tick lock, `test/tick.test.ts`

modified: `src/weaver.ts`, `src/main.ts`, `README.md`, `AGENTS.md`, `DESIGN.md`, `LANES.md`

## Size

L
