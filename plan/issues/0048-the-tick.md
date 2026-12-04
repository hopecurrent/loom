---
id: 0048-the-tick
blocked-by: [0046-the-thread-record, 0047-decide, 0049-the-job-names-its-input]
budget: 3
touches: [src/weaver.ts, src/tick.ts, src/fix.ts, src/main.ts, test/tick.test.ts, test/fix.test.ts, test/weaver.test.ts, README.md, AGENTS.md, DESIGN.md, GETTING-STARTED.md, plan/PROTOCOL.md]
brief: plan/issues/0048-the-tick.md
resolves: [LEASE-reap, GATE-serial, ISO-cleanup]
size: L
---
# The tick applies what decide returns

Amended: 0005-2026-12-03-no-large-issues.md—split into 0065 to 0069; this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

Part of the controller design the owner accepted on 2026-12-03
(`plan/amendments/0004-2026-12-03-the-controller.md`).

A weaver today is one long command that polls a batch and exits. Nothing reaps,
nothing fetches before a run, a green fix never lands, and a finished job's
worktree stays. Loom must also run where no process lives for long.

The timer stays outside loom. It calls one command, and that command does one
pass.

## Seam

The timer and loom.

## What to build

`loom weaver tick --repo=NAME [--base=main]`:

1. Take the tick lock for the target. A tick that finds it held exits 0.
2. Fetch the target's remote into its clone.
3. Build the view from the approved issues (the `Approved` port), the threads, the
   jobs and leases, the `main` commit, today's spend from the ledger, and the
   caps and allowed models from the environment (0042's names).
4. Call `decide`.
5. Apply each action in order, each in its own transaction, and record the
   thread's transition with it. `land` goes through the forge, with the
   candidate's recorded head.
6. Print one line per action. Print nothing when there are none.

Then retire what the thread record replaces:

- The fix loop stops keeping its own store. A next attempt is an `enqueue`
  action; the fix task's text still comes from `fixTaskText`.
- `loom weaver start` and `show` leave. The amendment says so.
- No job edits `LANES.md`, and no brief lists it. The file stays until the
  spec's own check reads the thread record. The principal keeps it until then.
- `GETTING-STARTED.md` shows a launchd timer and a cron line that call the tick.

## Invariants

1. A tick that dies at any step loses nothing: the next tick finishes the work.
   (Tier 6: a test kills the tick after each action in turn and runs it again.)
2. Two ticks never overlap. (Tier 6: a held lock.)
3. The tick adds no decision of its own. (Tier 6: a test passes a fake `decide`
   that returns nothing, and asserts that the stores keep their bytes.)

## Definition of done

`./checks` exits 0. `test/tick.test.ts` passes with a fake agent and a temporary
repository, and each case fails on the base:

- an approved issue becomes a thread, a job, a candidate and a commit on `main`
  over successive ticks, with a fake worker between them
- a failed first attempt and a green second attempt end on `main`
- a blocked issue starts only after its blocker lands
- a landed thread leaves no worktree
- a tick killed after each action leaves a state the next tick completes

## Verification

```sh
./checks
node --test test/tick.test.ts
./bin/loom issue check plan/issues/0048-the-tick.md
```

## Non-goals

- Installing the timer. The deployment does that.
- Starting workers.
- Moving the stores out of the tree (0035).
- Removing `LANES.md`. The spec's check requires the file today.

## Surface delta

added: `src/tick.ts`, the `weaver tick` verb, `test/tick.test.ts`

modified: `src/weaver.ts`, `src/fix.ts`, `src/main.ts`, their tests, `README.md`, `AGENTS.md`, `DESIGN.md`, `GETTING-STARTED.md`, `plan/PROTOCOL.md`

removed: the `weaver start` and `weaver show` verbs, the fix loop's own store

## Size

L
