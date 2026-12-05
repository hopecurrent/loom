---
id: 0095-tick-picks-the-forge-from-the-environment
blocked-by: [0094-github-forge-reads-the-verdict]
budget: 1
touches: [src/tick.ts, specs/04-gate.md, test/tick-forge.test.ts, GETTING-STARTED.md]
brief: plan/issues/0095-tick-picks-the-forge-from-the-environment.md
resolves: []
size: S
---
# Let the tick pick the forge adapter from `LOOM_FORGE`

The owner withdrew this issue on 2026-12-05. Loom records the repository for each approved issue, so one setting for the whole install is the wrong place to choose the merge step. A new issue replaces this one, and this issue does not run.

Accepted by the owner, 2026-12-04. Written by the principal.

The tick always builds the local adapter (`src/tick.ts:522`). The GitHub
adapter (0093, 0094) has no way in.

## Seam

The one place the tick builds its forge.

## What to build

- `LOOM_FORGE=github` makes the tick use `GitHubForge`. `LOOM_FORGE=local`,
  or no value, keeps `LocalForge`.
- Any other value stops the tick before it applies an action, with exit
  status 2 and a line that names the value and the two it accepts.
- `GETTING-STARTED.md` lists `LOOM_FORGE` with the other settings, and says
  what the GitHub adapter needs. It needs `gh` signed in, and a protected
  `main` that requires the `checks` check.
- `specs/04-gate.md` gains the rule `GATE-forge-choice`.

## Definition of done

`./checks` exits 0. `test/tick-forge.test.ts` is the one test file for
`GATE-forge-choice`. It covers three cases, which are `github`, unset, and a wrong
value. It fails on the base.

## Verification

```sh
./checks
node --test test/tick-forge.test.ts
./bin/loom issue check plan/issues/0095-tick-picks-the-forge-from-the-environment.md
```

## Non-goals

- Any change to either adapter.
- Changing the default.
- Editing `LANES.md`.

## Surface delta

added: `LOOM_FORGE`, `test/tick-forge.test.ts`, `GATE-forge-choice`

modified: `src/tick.ts`, `specs/04-gate.md`, `GETTING-STARTED.md`

## Size

S
