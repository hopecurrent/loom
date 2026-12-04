---
id: 0065-the-tick-reads-and-prints
blocked-by: [0061-decide-done-and-owner, 0064-a-result-names-its-candidate]
budget: 1
touches: [src/tick.ts, src/main.ts, test/tick.test.ts, README.md]
brief: plan/issues/0065-the-tick-reads-and-prints.md
resolves: [LEASE-reap]
approved: 2026-12-03
size: S
---
# The tick builds the view and prints what decide returns

Accepted by the owner, 2026-12-03. Written by the principal.

A weaver today is one long command that polls a batch and exits. Loom must also run where no process lives for long. A timer outside loom calls one command, and that command does one pass.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The timer and loom.

## What to build

- `loom weaver tick --repo=NAME [--base=main]` takes the tick lock for the
  target. A tick that finds the lock held exits 0.
- It fetches the target's remote into its clone.
- It builds the view from the approved issues, the threads, the jobs and
  leases, the `main` commit, the day's spend from the ledger, and the caps and
  allowed models from the environment.
- It calls `decide` and prints one line per action. It applies none yet.
- With no actions it prints no line.

## Definition of done

`./checks` exits 0. `test/tick.test.ts` uses a temporary repository. An approved issue prints one `open-thread` line, a held lock exits 0, and the stores keep their bytes. Each fails on the base.

## Verification

```sh
./checks
node --test test/tick.test.ts
./bin/loom issue check plan/issues/0065-the-tick-reads-and-prints.md
```

## Non-goals

- Applying an action (0066, 0067).
- Editing `LANES.md`.

## Surface delta

added: `src/tick.ts`, the `weaver tick` verb, `test/tick.test.ts`

modified: `src/main.ts`, `README.md`

## Size

S
