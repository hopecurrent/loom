---
id: 0083-the-docs-name-the-tick
blocked-by: [0067-the-tick-lands]
budget: 1
touches: [README.md, AGENTS.md, DESIGN.md, plan/PROTOCOL.md]
brief: plan/issues/0083-the-docs-name-the-tick.md
resolves: []
approved: 2026-12-04
size: S
---
# The docs name the tick and the thread record

Accepted by the owner, 2026-12-04, who asked for smaller issues that run side by side. Written by the principal.

Amendment `0008-2026-12-04-smaller-and-side-by-side.md` split a larger issue into this one and its neighbours.

The tick now does what the batch weaver and the fix loop did (0065 to 0067). This issue removes one part of the old code.

## Seam

The documents.

## What to build

- `README.md`, `AGENTS.md`, `DESIGN.md`, and `plan/PROTOCOL.md` name
  `loom weaver tick` and the thread record in place of the batch weaver and
  the fix loop's store.
- No source file changes.

## Definition of done

`./checks` exits 0. `grep -n "weaver start" README.md AGENTS.md DESIGN.md plan/PROTOCOL.md` prints no line.

## Verification

```sh
./checks
grep -n "weaver start" README.md AGENTS.md DESIGN.md plan/PROTOCOL.md; test $? -eq 1
./bin/loom issue check plan/issues/0083-the-docs-name-the-tick.md
```

## Non-goals

- Any change under `src/` or `test/`.
- Removing `LANES.md`. The spec's check requires the file today.
- Editing `LANES.md`.

## Surface delta

modified: `README.md`, `AGENTS.md`, `DESIGN.md`, `plan/PROTOCOL.md`

## Size

S
