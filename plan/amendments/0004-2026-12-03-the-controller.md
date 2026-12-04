---
affects: [0040, 0041, 0044, 0045]
owner: the owner
expires: 0048
status: closed
---
# The controller replaces four issues

On 2026-12-03 the owner accepted one design in place of four issues written the
same afternoon. None of the four had run. The change is permanent: there is no
deferral to expire, and the `Amended:` line at the top of each issue is the
catch-up.

The four issues each closed one gap. The gaps share a cause: loom keeps no
record of the issue the owner approves. A job is one attempt, a fix is a retry
under another id, a land is one branch, and a lane is a row that each job edits
by hand.

## What the tree said

The line numbers are those of commit `14db7ec`, before the `Amended:` lines.

`plan/issues/0040-the-weaver-tick.md`:

- line 41: "Enqueue each approved issue that is ready and has no job yet."
- line 43: "An issue is ready when every `blocked-by` id has a lane row on `main`
  whose state is `done`."

`plan/issues/0041-a-green-fix-lands.md`:

- line 25: "The tick (0040) treats a `succeeded` job whose source is
  `fix:<issue>` as the candidate for that issue, and lands it by the same step."

`plan/issues/0044-after-a-land.md`:

- line 26: "When an issue lands, the tick removes the worktrees of its job and
  of its fix jobs, and deletes their `job/` branches from the clone."
- line 31: "A land refused for `merge-conflict` queues one fix task, as a red
  check does."

`plan/issues/0045-the-lander-closes-the-lane.md`:

- line 33: "`loom land BRANCH --lane=ID`. After the lander merges `main` into
  the candidate and before it runs the checks, it closes the row for `ID` in
  the merged tree and adds that change to the merge commit."

## What it says now

- A thread is one approved issue on one target, from approval to `main`. The
  weaver's store keeps it as a row. The row holds the input commit, the budget, the
  state, the attempts, the spend, the candidate and the landed commit (0046).
- One pure function, `decide`, reads the threads, the jobs, the leases, `main`
  and the day's spend, and returns the actions. A fix is the thread's next
  attempt. A landed thread's worktree goes. A conflict starts the next attempt
  (0047).
- `loom weaver tick` builds the view, calls `decide`, applies the actions, and
  exits. A timer outside loom calls it (0048).
- A job names its input commit and its model, and a green result names its
  branch and head commit (0049).
- No job edits `LANES.md`. `loom lanes` prints the threads.

## What each issue does

- `0040`: nothing. It does not run. 0048 builds the tick.
- `0041`: nothing. It does not run. 0046 and 0047 make a fix an attempt.
- `0044`: nothing. It does not run. 0047 and 0048 remove the worktree and retry
  a conflict.
- `0045`: nothing. It does not run. 0046 and 0048 take the lane out of the
  jobs' hands.
