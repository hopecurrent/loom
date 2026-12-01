---
id: 0001-scaffold-and-checks
priority: 10
blocked-by: []
touches: [package.json, tsconfig.json, src/, test/, checks, bin/loom]
brief: plan/issues/0001-scaffold-and-checks.md
---
# Task: Scaffold and the checks

Epic: `plan/goal.md`. A TypeScript project on Node 24 that runs without a build step, with a test runner and a set of checks. Nothing else may land until `./checks` exists.

## Seam

the repository itself: what a change is checked by

## What to build

- `package.json` (type: module) with `test` and `typecheck` scripts; `tsconfig.json`; `src/`, `test/`
- Node 24 runs the sources directly (no bundler, no build step)
- `bin/loom` prints a version and exits 0
- `./checks` runs `node --test test/` and `tsc --noEmit`, and fails if either fails
- `var/` is gitignored; three tests exist, one of them a real assertion that a broken function fails

## Invariants

1. `./checks` is one command, and it fails when either half fails
2. no build step: Node 24 runs the sources

## Mechanism, by tier

- Tier 2: nothing bypasses `./checks`; it is the only entry
- Tier 5: `./bin/loom version` against the real Node runtime
- Tier 6: a deliberately broken function fails the checks

## Steps

1. create the project files and the CLI stub
2. write four tests, one of which can fail
3. prove red on break, green on restore

## Definition of done

`./checks` exists and runs `node --test` and `tsc --noEmit`.
A broken test makes `./checks` exit non-zero.
`./bin/loom version` prints a version and exits 0.
`git` ignores `var/`.

## Verification

`./checks` exits 0 on the scaffold.
A deliberately broken test makes `./checks` exit 1.
`./bin/loom version` exits 0 under Node 24.

## Non-goals

- a build step
- a bundler
- a second check command

## Surface delta

new: `package.json`, `tsconfig.json`, `src/`, `test/`, `checks`, `bin/loom`

## Size

S
