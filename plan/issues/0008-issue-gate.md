---
id: 0008-issue-gate
priority: 55
blocked-by: [0001]
touches: [src/issue.ts, test/issue.test.ts, checks]
brief: plan/issues/0008-issue-gate.md
---
# Task: Issue gate, local

Epic: `plan/goal.md`. Refuse work that cannot be verified. A markdown task file passes only if it states a definition of done, a verification, non-goals, a surface delta and a size.

## Seam

the brief a session is allowed to start

## What to build

- `loom issue check <file>` parses the five headings and exits 1 with the missing ones named
- `loom issue check plan/issues/*.md` passes on the current plan
- an issue whose verification is empty or says "tests pass" is refused
- the check is what the plan's own files are linted with in the checks

## Invariants

1. an issue without a definition of done, verification or non-goals is refused
2. the check names every missing section, not the first
3. the plan's own files pass the check

## Mechanism, by tier

- Tier 3: one parser, one result type
- Tier 5 uses five fixtures (the good one and four incomplete)
- Tier 6: `verification` that says only "tests pass" is refused

## Steps

1. parse the sections
2. the missing-section message
3. wire it into `./checks`

## Definition of done

`loom issue check` exits 1 and names every missing section.
The gate refuses an empty verification, or one that says only "tests pass".
`./checks` runs the gate on `plan/issues/*.md`.
The gate refuses a file with one legacy heading alone like any other file.

## Verification

`node --test test/issue.test.ts` passes.
The suite sends a Seam-only file through the command and expects exit 1.
`loom issue check plan/issues/*.md` passes on the plan.

## Non-goals

- a template generator
- a prose review of the brief
- a separate list of grandfathered files

## Surface delta

new: `src/issue.ts`, `test/issue.test.ts`
changed: `checks`

## Size

S
