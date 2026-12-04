# The land protocol

Status: 2026-11-29. No forge sits in the loop: no pull requests, no merge queue,
no hosted CI. An agent lands its own work on `main`, under four rules plus
one lock. This file is the contract every task file assumes.

## While this repository grows

Loom's own lanes now land through the gate, by the owner's word of
2026-12-03: "loom shouldn't be barred". 0011 measured the loop, and `0025b`
and `0028b` landed through `loom land`.

- A lane branch reaches `main` through `loom land`, past the gate every
  target repository passes. The lander reads the checks from `main`, runs them
  on the merged tree, and pushes that tree.
- A lane may also land by `git merge` and a push, and only after `./checks`
  passes on the merged tree.
- Two lanes landed that way before the first rule, `0020` and `0021`.
  `var/land.db` keeps the rows.
- A change to `checks`, `.loom/` or `.github/workflows/` lands by hand at any
  time. The lander refuses a candidate that edits the policy judging it
  (`GATE-checks-source`), and that refusal is the design.
- The checkout a land is pushed to has `main` checked out, so it sets
  `receive.denyCurrentBranch` to `updateInstead`. `GETTING-STARTED.md` says
  how.
- This repository writes no ledger row for its own work until `0011`. Until
  then, no claim rests on `loom cost report`.

## One pass is the whole loop

A timer outside loom calls `loom weaver tick --repo=NAME` and that call is the
whole loop: it takes the target's tick lock, fetches the remote, builds the view
from the approved issues, the threads, the jobs and leases, the target's `main`
commit, the day's spend and the caps, calls `decide`, and applies each action in
its own transaction. There is no process that lives for a batch, no batch
weaver, and no store of the fix loop's own.

The state the loop keeps is the thread record, `var/weaver.db`: one row per
target and issue, in one of six states (`waiting`, `ready`, `running`,
`candidate`, `landed`, `parked`), with a `thread_events` log beside it. Every
move is a legal transition, and every write carries its event. A red run is a
thread that has not landed; the tick queues its next attempt until the thread's
attempts run out and the tick parks it. A person's word, and only that, takes a
thread out of `parked`.

## The rules

1. **The checks are read from `main`, not from your branch.** A branch cannot widen
   the checks it is judged by. On GitHub the same rule is expressed by the
   required check: `checks` runs `./checks` on the merge group, with the workflow
   definition coming from `main`.
2. **The tree that lands is the tree the checks saw.** GitHub's merge queue
   provides this for free: it merges the candidate onto the current `main` and
   requires `checks` on that merged group. A green branch alone is not a landing.
3. **Never force-push.** Not the branch, not `main`.
4. **A character opens a pull request; the owner does not.** The PR is the
   record: what changed, what ran, what is unverified. Auto-merge is armed when
   the PR opens, so the queue does the landing and no human clicks merge.
5. **One writer.** On a repository with no forge, `loom land` still takes a lock
   for the merge-test-push window; on GitHub the queue serialises landings and
   the lock is not needed.

## Why a pull request and a queue

Not ceremony. Each mechanism closes a failure that has a name:

| failure | what closes it |
|---|---|
| a change that weakens the check judging it | the checks are read from `main`; the workflow on the merge group is `main`'s, not the branch's |
| ten branches green alone, `main` red together | the queue tests the **merged group**, not the branch |
| `main` moves while you are testing | the queue re-merges and retests; the tree that lands is the tree that was tested |
| two landers at once | the queue serialises; a branch push invalidates its queue entry |
| a dead or late agent overwrites a newer attempt | the branch head is what the queue saw; a changed head is retested |
| nobody can say who did what | the PR is the record and the ledger is the cost |
| someone has to click merge at 23:00 | opening the pull request arms auto-merge; ordering without a human |

**The merge queue is off for now.** It stalled twice (a green merge group and an
entry stuck in `AWAITING_CHECKS`, then an entry never built), so the gate is the
required check on the pull request, with direct pushes blocked by the ruleset.
That keeps the property that matters (nothing lands without `checks`) without the
stall. Re-enable it when the stall is understood, not by default.

A repository with no forge gets the same guarantees from `loom land` and a lock,
which is strictly weaker: one writer, no second pair of eyes, no server-side
record. That is the trade, and it is why the forge is worth having once there is
anyone else, or any agent, that can push.

## What an agent does before landing

```sh
# 1. finish the work on your branch, in your worktree
./checks                        # your own fast loop, while you iterate

# 2. bring main in, because it may have moved, and it may be broken
git fetch origin
git merge origin/main        # resolve conflicts on your branch, not on main

# 3. if main was already broken, fix it in a SEPARATE commit
#    chore(main): <what was broken>, never folded into the task commit

# 4. push the branch and open the PR, with auto-merge armed
git push -u origin <branch>
loom pr <branch>             # opens it, arms the queue, returns the URL
```

Nothing pushes `main` directly. The queue merges when `checks` passes on the merge
group. `loom pr` refuses when:

- the checks fail (records the failing check, pushes nothing);
- the branch is behind `main` (re-merges and retests under the lock);
- the tested tree differs from the tree at push time (retests, does not push);
- the diff touches `.loom/checks`, `.github/workflows/` or the test configuration
  (policy, not code);

On a repository with no forge, the same checks run in `loom land`, which also
takes the lock; the protocol is otherwise identical.

## When `main` is broken on arrival

You will find `main` red, because another agent landed something that only
passed on its own branch. The rule:

- **a fix for unrelated breakage is its own commit**, `chore(main): …`, and it is
  named in the session sentence;
- it is **not** folded into the task commit, so a reviewer can tell the two apart;
- if the fix needs more than one line, stop and file it as a task. Do not fix the world
  inside someone else's change.

## Commit messages

```
<type>(<scope>): <what changed, imperative>

why: <the reason, one or two lines>
checks: <the check commands that ran>
not-verified: <what the checks do not cover>
issue: plan/issues/<file>
```

The `not-verified` line is the one a human actually reads. "None" is a claim;
say what you did not test.

## The task format

Every file in `plan/issues/` has five `##` headings, and the issue gate
(`loom issue check`, which `./checks` runs) enforces them:

- **Definition of done.** Checkboxes a reviewer can observe;
- **Verification.** The command or file that proves it, not "tests pass";
- **Non-goals.** What this task must not do, so it does not sprawl;
- **Surface delta.** Files added or changed, so two tasks do not collide;
- **Size.** `S` or `M`.

An issue holds one behaviour and the test that holds it. A size of `L` is refused:
`L` means split, so each piece is one work item and lands green alone. An issue
that names an amendment in its first twelve lines is history and does not run, so
its size is not a claim about a run and the gate lets it through.

A task that cannot fill those in is not ready, and the gate says so.

## What replaces review

The commit, the checks output, and the ledger row. No second pair of eyes exists
until the owner reads the session sentence. That is the trade this protocol makes
in exchange for one lander, no queue, and no forge: the checks are the review.
