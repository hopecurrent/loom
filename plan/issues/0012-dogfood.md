---
id: 0012-dogfood
priority: 110
blocked-by: [0009, 0010]
touches: [plan/friction.md]
brief: plan/issues/0012-dogfood.md
---
# Task: Build loom with loom

Epic: `plan/goal.md`. Run the next pass of loom's own issues through the session loop, and fix only what that exercise exposes.

## Seam

loom against itself

## What to build

- a session of at least three of loom's own open issues runs through the loop
- every issue lands by `loom land`, not by hand
- the session sentence is produced and read by the owner
- friction found is written to `plan/friction.md` and either fixed in this issue or filed as the next one

## Invariants

1. every issue in the session lands by `loom land`
2. the session sentence is read by the owner
3. friction is written down before it is fixed

## Mechanism, by tier

- Tier 5: a session of loom's own issues
- Tier 6: a failure that needs the owner is named, not hidden

## Steps

1. pick three open issues
2. run the session
3. write the friction

## Definition of done

A session of at least three open issues runs through the loop.
Every issue lands by `loom land`.
The owner reads the session sentence.
Friction is in `plan/friction.md` and either fixed here or filed next.

## Verification

`loom session show` prints the sentence for the session.
`var/land.db` has a landed row for every issue in it.
`plan/friction.md` lists what the run exposed.

## Non-goals

- hand-merging a branch
- a feature the run did not expose
- a second session in parallel

## Surface delta

new: `plan/friction.md`

## Size

M
