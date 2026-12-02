---
id: 0025-the-plan-says-what-is-open
priority: 88
blocked-by: []
touches: [plan/PLAN.md, AGENTS.md, plan/issues/0015-the-bar-survives-the-desk.md]
brief: plan/issues/0025-the-plan-says-what-is-open.md
---
# The plan says what is open

Epic: `plan/goal.md`. Three files still describe the plan as it stood a week
ago. `plan/PLAN.md` counts thirteen tasks, its table stops at 0013, and the
review step tells the owner to read thirteen files. `AGENTS.md` calls three
doors "planned lanes (`LANES.md`)" and `LANES.md` has no row for any of them.
Row 0015 points its doc cell at 0014's brief.

## Seam

`plan/PLAN.md` and `AGENTS.md` → a reader who wants the state of this work

## What to build

- `plan/PLAN.md`: the table lists every brief under `plan/issues/`, not the
  first thirteen. The opening sentence stops counting tasks, and step 1 of "What
  the owner does" stops naming how many files there are. Keep the phases and the order;
  a lane's phase goes in its row.
- `plan/issues/0015-the-bar-survives-the-desk.md`: a record of what landed.
  Since 0015, a lane row closes when its branch merges, and a run's work
  directory stays out of both trees. 0015 has already landed, so the brief
  states what the tree now does and the check that holds it, not what to do
  next.
- `AGENTS.md`: the four sentences about the HTTP door, the MCP door, and `pr`
  say the work is still to come and is not a lane yet. A row in `LANES.md`
  promises a brief, and none of those three has one.

## Invariants

1. A lane row's doc cell names a file that exists, and that file is its own.
2. `./checks` passes: the standards check reads the lanes table, and the issue
   gate reads every brief under `plan/issues/`.
3. No sentence in the plan counts its tasks, so no count can go stale again.
4. The closed brief reads as a record. Nobody opens it expecting work.

## Mechanism, by tier

- Tier 3, the table, the sentences, and a brief the gate accepts
- Tier 5, a reader opens `plan/PLAN.md` and `AGENTS.md` and finds no claim the
  tree contradicts
- Tier 6, the standards check's lanes clause and the issue gate fail on a doc
  cell that names no file

## Steps

1. `plan/PLAN.md`: the table, and the two sentences that count.
2. `plan/issues/0015-the-bar-survives-the-desk.md`.
3. `AGENTS.md`: the four sentences about the doors.

## Definition of done

The table in `plan/PLAN.md` lists every file under `plan/issues/`.
No sentence in `plan/PLAN.md` or `AGENTS.md` counts the tasks or the briefs.
`plan/issues/0015-the-bar-survives-the-desk.md` exists and the issue gate
accepts it.
`AGENTS.md` names no lane row that `LANES.md` does not have.
`./checks` passes.

## Verification

```sh
./bin/loom issue check plan/issues/*.md
./checks
git grep -n "thirteen" -- plan/PLAN.md AGENTS.md    # prints nothing
git grep -n "planned lane" -- AGENTS.md             # every hit says it is not a lane
```

## Non-goals

- a new lane for `pr`, `serve`, the HTTP door, or the MCP door
- rewriting the briefs of lanes that landed with their own
- a generated index of the plan
- the `LANES.md` rows; the dispatcher owns those

## Surface delta

changed: `plan/PLAN.md`, `AGENTS.md`
new: `plan/issues/0015-the-bar-survives-the-desk.md`

## Size

S
