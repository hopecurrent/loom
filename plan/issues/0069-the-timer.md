---
id: 0069-the-timer
blocked-by: []
budget: 1
touches: [GETTING-STARTED.md, deploy/loom-tick.plist, deploy/README.md]
brief: plan/issues/0069-the-timer.md
resolves: []
approved: 2026-12-03
size: S
---
# The docs show the timer that calls the tick

Amended: 0008-2026-12-04-smaller-and-side-by-side.md—waits on no issue, and runs beside the tick

Accepted by the owner, 2026-12-03. Written by the principal.

A weaver today is one long command that polls a batch and exits. Loom must also run where no process lives for long. A timer outside loom calls one command, and that command does one pass.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The deployment and loom.

## What to build

- `deploy/loom-tick.plist` is a reference launchd job that calls
  `loom weaver tick` once a minute, with the deployment's environment file.
- `GETTING-STARTED.md` shows how to load it, and shows the one cron line that
  does the same on a server.
- It lists the settings a tick needs, `SPEC` and the clone's fetch setting
  among them.

## Definition of done

`./checks` exits 0. `plutil -lint deploy/loom-tick.plist` exits 0.

## Verification

```sh
./checks
plutil -lint deploy/loom-tick.plist
./bin/loom issue check plan/issues/0069-the-timer.md
```

## Non-goals

- Installing the timer on the desk. The principal does that with the owner's go.
- Starting workers.
- Editing `LANES.md`.

## Surface delta

added: `deploy/loom-tick.plist`

modified: `GETTING-STARTED.md`, `deploy/README.md`

## Size

S
