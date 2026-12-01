# The land protocol

Status: 2026-11-29. No forge sits in the loop: no pull requests, no merge queue,
no hosted CI. An agent lands its own work on `main`, under four rules plus
one lock. This file is the contract every task file assumes.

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
| nobody can say who did what | the PR is the record; `character:` is the judgement; the ledger is the cost |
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
- the branch has no `character:` trailer in its commits.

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
character: <the character the bot was running under>
issue: plan/issues/<file>
```

The `not-verified` line is the one a human actually reads. "None" is a claim;
say what you did not test.

The `character` line is not decoration. The commit is authored by the machine
identity (`loom <loom@users.noreply.github.com>`), and the character says which
voice and which judgement produced it: `flax` for this repository, `auditor` for
`principal`, and so on. A commit without it is refused by `loom land` once 0007
exists, and by review before that.

## The task format

Every file in `plan/issues/` has five headings, and the issue gate (`loom issue
check`, which lands with 0008) enforces them:

- **Goal.** One paragraph, the outcome, not the plan;
- **Definition of done.** Checkboxes a reviewer can observe;
- **Verification.** How a reviewer proves it, ideally with a command;
- **Non-goals.** What this task must not do, so it does not sprawl;
- **Surface delta.** Files added or changed, so two tasks do not collide.

A task that cannot fill those in is not ready, and the gate says so.

## What replaces review

The commit, the checks output, and the ledger row. No second pair of eyes exists
until the owner reads the session sentence. That is the trade this protocol makes
in exchange for one lander, no queue, and no forge: the checks are the review.
