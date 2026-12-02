# Plan: build loom on one machine

Status: 2026-12-01. A goal (0000) and the tasks below, in six phases. Each issue
carries its own brief; this file is the order, not the tracker. The broker, the
runner and the land live in this repository and run on your machine; a forge is
optional, and `plan/PROTOCOL.md` gives the path with one. The cloud shape in `plan/archive/cloud-v1/` waits until loom works locally.

## The loop this builds

```
task file ──▶ loom enqueue ──▶ runner (worktree + agent) ──▶ loom pr
                                                              │
                                    open PR, arm auto-merge, the queue runs
                                    `checks` on the merged group, and lands
```

A character opens a pull request and arms auto-merge; GitHub's queue runs `checks`
on the merged group and lands it. On a repository with no forge, `loom land` does
the same behind a lock. `plan/PROTOCOL.md` is the contract.

## The tasks

| # | task | size | phase |
|---|---|---|---|
| 0000 | **the goal**: what done means | — | 0: foundation |
| 0001 | scaffold and the checks | S | 0: foundation |
| 0002 | cost ledger, from the first dollar | M | 0: foundation |
| 0003 | port the fence rules | M | 1: core |
| 0004 | store and the custody transaction | M | 1: core |
| 0005 | broker command line | M | 1: core |
| 0006 | runner: one job, one worktree, one log | M | 2: pipeline |
| 0007 | **land: pull request and queue, or the lock** | L | 2: pipeline |
| 0008 | issue gate, local | S | 2: pipeline |
| 0009 | session: batch, concurrency, sentence | M | 3: loop |
| 0010 | fix loop: red to a new task | M | 3: loop |
| 0011 | measure the real repository | S | 4: prove |
| 0012 | build loom with loom | M | 4: prove |
| 0013 | go public safely | M | 5: publish |
| 0014 | where a session works: a worktree, and a hook that refuses the primary one | S | 0: foundation |
| 0015 | the bar survives the desk: a lane row closes with its merge, and a run's work dir stays out of the tree | S | 0: foundation |
| 0017 | wire the fix loop into the run and land path | S | 3: loop |
| 0018 | a work area for the checks: a clone with the spec inside | M | 2: pipeline |
| 0019 | the land step: a session lands its green branches, one at a time | M | 2: pipeline |
| 0020 | no credentials in the workspace | M | 2: pipeline |
| 0021 | the public tree: vendor pages leave, notes cite their URLs | M | 5: publish |
| 0022 | the secret scan is not ours: push protection and the sanitizer own it | S | 5: publish |
| 0023 | the ledger row carries what the run reported it cost | M | 4: prove |
| 0025 | the plan says what is open | S | 0: foundation |

`0000` is not a task: it is the statement every other issue is judged against,
and it is the first thing to read.

Critical path: `0001 → 0002 → 0003 → 0004 → 0005 → 0006 → 0007 → 0009 → 0010`.
0008 runs anywhere after 0001. 0011 waits for 0006 and 0007; 0012 waits for
0009 and 0010.

## Order of work, and why

1. **0001 and 0002 first.** Nothing lands without a set of checks, and no month is
   accounted without the ledger. Both are small.
2. **0003 and 0004 next.** The fence is the only tested asset loom has; port it
   before writing anything that depends on custody.
3. **0005 makes it usable**, 0006 makes it do work, **0007 makes it safe**.
   0007 is the keystone: it is the whole merge queue, compressed to a lock, a
   merge, a set of checks run and a push.
4. **0009 and 0010 make it a session**: a batch and a self-healing failure.
5. **0011 is the sanity check.** One real task on a real repository, timed and priced.
   If the loop is not fast enough to build loom with, stop and fix that before
   0012.
6. **0012 is the point**: loom's own next issues run through loom.

## What this costs

Local runs cost no infrastructure; the only money is tokens, and `0002` records
them from the first run. At mid tier ($0.35/task) the tasks come to **~$4–8
in tokens**, plus fix attempts (20%), under $10 to have a working loom. The
cloud shape was $30–60 because it paid for sandboxes; this one pays for nothing
but the model.

Everything measured from now on includes a real repository work: `run.project` is
`loom` or any project, and `0011` is where a real repository first enters the ledger.

## Publishing

Loom goes public under a new org (0013). That changes hosting, not the flow: the
owner still lands by lock and never opens a PR; contributors open PRs and CI runs
`./checks` on them. The internal credential flow and the internal hostname move out of the public
tree first.

## What is deferred, deliberately

| deferred | until | why |
|---|---|---|
| Cloudflare Sandboxes | loom works locally | the local runner is the same interface; port it, do not design it twice |
| a forge as the land path | never for the owner's land | contributors use PR checks; the owner lands by lock |
| merge queue / speculation | if the queue ever exceeds a slot | the lock is enough for one owner |
| hosted checks in CI | done for contributors | the workflow runs `./checks` on a pull request; the owner's land runs it locally |
| email notification | 0009's `NOTIFY_CMD` hook | a file plus one command is enough to start |
| the price of a run | 0011 closes (`plan/amendments/0001-2026-12-01-price-is-paused.md`) | the row carries usage since 0023, and nothing asks for it yet |

## Working agreements

- **Read the reference code before writing.** `references/repos.md` (sandbox SDK,
  containers, bors, sccache, cargo-mutants, stateright) and `references/clone-repos.sh`.
- **One task, one branch, one land.** No task edits another's surface.
- **`.loom/checks`, `bin/loom`'s policy checks, and `plan/PROTOCOL.md` are code-owned.**
  A task may not weaken them.
- **Every run writes a ledger row** from 0002 onward.
- **A task that cannot state its verification is not ready**: the issue gate
  (`loom issue check`, 0008) is the last word, and `./checks` runs it once 0008 lands.

## What the owner does

1. Read `plan/PROTOCOL.md` once, and the task files under `plan/issues/`.
2. Run 0001, 0002, 0003, 0004 in order (each is one agent pass).
3. From 0005, use `loom` to run the rest.
4. Read one sentence per session after that, and the monthly CSV from 0002.
