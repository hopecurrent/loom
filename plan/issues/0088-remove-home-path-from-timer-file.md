---
id: 0088-remove-home-path-from-timer-file
blocked-by: []
budget: 1
touches: [deploy/loom-tick.plist, GETTING-STARTED.md, test/timer-file.test.ts]
brief: plan/issues/0088-remove-home-path-from-timer-file.md
resolves: []
approved: 2026-12-04
size: S
---
# Remove unnecessary coupling between home and timer function; load the environment file

Accepted by the owner, 2026-12-04. Written by the principal.

Two faults in `deploy/loom-tick.plist`, landed by 0069.

- It holds one person's home path on four lines (`:32`, `:42`, `:54`, `:56`).
  The publication guard reports each, and refuses the push of loom's `main`.
- It names the environment file with an `EnvironmentFile` key (`:41`). launchd
  has no such key and ignores it. The tick then starts without
  `LOOM_MODELS_ALLOWED`, `LOOM_DAY_CAP_USD` and `LOOM_RUN_CAP_USD`, and loom
  refuses to run.

## Seam

The deployment's timer file. No file under `src/` changes.

## What to build

- Each path in the file becomes the placeholder `@LOOM_HOME@`.
  `GETTING-STARTED.md` gives the one `sed` line that writes the installed copy
  with the real path.
- The `EnvironmentFile` key leaves. The command reads the file itself:
  `set -a; . "$LOOM_HOME/var/loom.env"; set +a` before `exec`.

## Invariants

- No line of the file holds `/Users/` or `/home/`. (Held by the test.)
- Every top-level key is one launchd documents. (Held by the test, from a list
  in the test: `Label`, `ProgramArguments`, `EnvironmentVariables`,
  `StartInterval`, `RunAtLoad`, `ExitTimeOut`, `StandardOutPath`,
  `StandardErrorPath`, `AbandonProcessGroup`.)

## Definition of done

`./checks` exits 0. `test/timer-file.test.ts` fails on the base for both
invariants and passes after.

## Verification

```sh
./checks
node --test test/timer-file.test.ts
grep -c -E '/Users/|/home/' deploy/loom-tick.plist    # prints 0
./bin/loom issue check plan/issues/0088-remove-home-path-from-timer-file.md
```

## Non-goals

- Installing the timer. The principal does that after the tick lands.
- The cron line in `GETTING-STARTED.md`, beyond the same environment-file line.
- Editing `LANES.md`.

## Surface delta

added: `test/timer-file.test.ts`

modified: `deploy/loom-tick.plist`, `GETTING-STARTED.md`

## Size

S
