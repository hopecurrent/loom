# 0000. The goal

status: open · owner: the owner · character: flax · size: the whole project

## Goal

Loom lets one person hand a batch of agent tasks to a machine and come back to a
sentence: what landed, what failed, what needs a decision.

It does that without a forge, without a hosted CI, and without a server to patch:
a task is a markdown file, a run is one agent in one worktree, and a land is a
merge under a lock with the repository's own checks run from `main`. Every run
records what it cost.

The project counts as done (not "launched", done) when the owner can say:

- "give me these ten tasks", leave, and find ten branches tested and landed, or
  a named reason why not;
- `loom cost report` explains the month, including the design hour;
- no check can be weakened by the change it judges;
- nothing in the loop needs a human at a desk.

## Definition of done

- [ ] a task file in, a landed commit out, with the checks output attached
- [ ] a session of ten tasks completes unattended and produces one sentence
- [ ] a failure becomes a new task with the failing output, twice at most, then `needs:human`
- [ ] a stale run is refused (fence), and two landers cannot overlap (lock)
- [ ] the checks are read from `main`; a change that edits them is refused
- [ ] every run has a ledger row; the month exports to one CSV
- [ ] loom builds itself with this loop (0012)
- [ ] the repository is public and contains no secret and no internal host

## Verification

`0011` measures one real task on a real repository end to end; `0012` runs a session of
loom's own issues. If both sentences are true and boring, the goal is met.

## Non-goals

- a forge, pull requests, or a merge queue in loom's own path: the remote is a git remote
- hosting someone else's agents, multi-tenant anything
- Windows, macOS, iOS, or Tauri builds: the fleet is Linux, web only
- a dashboard, a UI, or a second way to run a task

## Surface delta

This issue changes nothing. It is the one every other issue is judged against.
