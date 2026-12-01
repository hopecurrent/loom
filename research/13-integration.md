# Your integration step

Status: 2026-11-29. Answers: **between "the agent finished" and "it is on main",
what happens, and what do you actually do?**

## The short version

You do nothing, unless something needs a decision. The gate merges each finished
branch onto the current `main`, runs the bar on the merged tree, and lands only
what passes. You get one message when the session is done or stuck.

What you never do: merge by hand, run the bar by hand, resolve a conflict by
hand, or decide whether a branch is good.

The mechanism is not novel — it is a merge queue, and GitHub, Zuul, Bors and
Mergify have all shipped one (`15-merge-queues.md`). What none of them has is an
actor to hand a red tree to, or a session to summarise twenty-five of them.

## What exists today

`crates/loom/src/gate.rs` already does most of it:

1. **promote** — every `succeeded` job whose `job/<id>` branch exists becomes a
   candidate, idempotent on its head commit;
2. **test** — a worktree at `main`, the bar read from **`main`** (not from the
   candidate), `merge --no-ff` the candidate, run every bar line, record each
   check and the resulting tree;
3. **land** — if the tree still matches what was tested, fast-forward or merge
   `main`; if `main` moved, `next_step` says *test again* rather than land;
4. **record** — candidate, tested-on commit, tested tree, landed commit, checks.

The candidate states are `queued → testing → passed → landed | rejected`. A red
merged tree is `rejected` with the failing check named. A merge that will not
apply is simply the check named `merge` failing.

So the integration step is a loop that runs `loom gate` every few seconds. What
is missing is not the gate; it is the session around it.

## What the session adds

| piece | why |
|---|---|
| **a drain loop on a timer** | today `loom gate` is a command; it should be a unit that runs while a session is open |
| **arrival order, not completion order** | land the candidate that has been waiting longest; a fast task should not jump a slow one that is already green |
| **speculation** | test candidate *n+1* against *n*'s predicted tree while *n* lands; if *n* lands, *n+1*'s tested tree is still the one that landed, and the invariant holds |
| **batching + bisect** | when the queue is deep, merge *k*, test once, and bisect on failure — the only way 30 candidates fit a window (see `09-sessions.md`) |
| **a rebase task on conflict** | a candidate that will not merge is not a human problem: it is a new job, "rebase onto main and resolve", run by the same agent |
| **an overlap flag** | two landed candidates that touched the same files are the ones worth reading; the flag comes from `git diff --name-only`, and it is cheap |
| **one push** | "ses­sion done / needs a decision / gate stuck", plus the sentence |

## The failure kinds, and who acts

The owner is not a handler. Every row below has an actor inside the system; the
rightmost column is what the owner *sees*, which is never a task.

| kind | detected by | actor | what happens | owner sees |
|---|---|---|---|---|
| main moved under a green candidate | `next_step` | gate | retest automatically | nothing |
| will not merge | check `merge` fails | agent | enqueue a **rebase task** with the conflict attached; retest | nothing |
| bar red because of this candidate | a named check | agent | reject; enqueue a **fix task** carrying the failing output | a line in the sentence |
| bar red because of a neighbour | red after a batch | gate → agent | bisect to the culprit; land the rest; fix task for the culprit | a line |
| flake | fails then passes on retry | session | one retry with the seed recorded; if it repeats, **quarantine** the test and open a task to fix it | a line |
| green, but overlaps another landing | diff overlap | session | lands; the overlap is recorded for a read-only **review task** | a line, plus a choice if the reviewer cannot decide |

Two rules survive all of this: **the bar comes from `main`** (a candidate cannot
widen its own acceptance) and **the tree that lands is the tree that was tested**
(a stale candidate is retested, not landed). Nothing above relaxes either.

The one case that can reach the owner is a **parked choice**: two tasks that both
landed and mean different things, where the bar cannot tell which was intended.
The session parks that item, keeps integrating the rest, and says so in the
sentence. Answering it is authority, not work — and even unanswered, it does not
block the session.

### "Green with overlaps" — what that flag is

Two candidates can both pass the bar and both land, and still touch the same
files. The tree compiles and the tests pass; what may be wrong is the *intent*.

Example: task A adds a field `retry_at` to `Session`; task B changes `Session`'s
timeout logic and assumes the field set is unchanged. Both are green alone and
together, because no test asserts the interaction. The overlap is visible from
`git diff --name-only` on each candidate — an intersection of paths, no heuristics
— and it is a *read*, not a gate: it never blocks a landing.

What it is for:

- it is the cheapest possible "these two are worth reading together", and it
  arrives in the sentence only when it happens;
- a read-only review task (a fresh agent with both diffs, the bar, and no write
  access) can usually say whether they conflict; if it cannot, the item is parked;
- a high overlap rate is a signal about **task granularity**, not about the gate.
  If ten of twenty-five tasks touch the same three files, the tasks are too
  coarse — split them, do not add machines.

## The timeline of a 25-task session

| clock | what happens |
|---|---|
| 0:00 | design hour ends; 25 tasks enqueued; 5 slots claim one each |
| 0:20 | first branches finish; candidates enter the queue |
| 0:25 | gate starts draining: ~5 min per candidate (affected-only bar) |
| 0:40 | speculation begins: a second lane tests the predicted next tree |
| 1:30 | 12 landed; a wave of 6 arrives; batch of 6, one run, 1 fails |
| 1:50 | bisect names the failing task; the other 5 land; the culprit gets a fix task |
| 2:30 | 22 landed; 2 rejected with named checks; 1 conflict → rebase task |
| 3:00 | fix and rebase land; 24 of 25 |
| 3:10 | nightly T2 starts (mutants, Miri, fuzz) on the batch |
| 4:00 | push: "24 of 25 landed. 1 rejected (clippy). 2 overlap in `runner/`. T2: 3 mutants survived." |
| morning | you read one sentence, optionally a diff summary per task |

Your touchpoints in that whole timeline: zero, unless the push says otherwise.

## Authority, not work

There are exactly three things that are the owner's and no one else's:

1. **the bar** — what counts as done. A file in the repository, changed by a
   commit, never by an agent inside a task it is judged by.
2. **the priorities** — what runs first when the queue is deeper than the slots.
3. **the intent** — when two landings mean different things and the tests cannot
   tell. This is the only question that can reach a person, and it is a choice,
   not a step.

Everything else — retesting, rebasing, bisecting, quarantining a flake, opening
the fix task — is an actor inside the system. If the owner is ever doing one of
those by hand, the session path is incomplete, not the owner's job.

## What to build, in order

1. **A gate timer** — `loom-gate.service`/`.timer`, running `loom gate --steps 1`
   every 10 seconds while a session is open. This alone turns today's command
   into an integration step.
2. **Rebase-as-a-task** — on a `merge` failure, enqueue a job whose task text is
   the conflict. It is the difference between "stuck until I look" and "self
   healing".
3. **Overlap flag + sentence** — both are reads over data the store already has
   (`git diff --name-only` per candidate, and the event log).
4. **The push** — one webhook on session end / decision needed.
5. **Speculation, then batching** — only when the queue, not the box, is the
   limit. `specs/04-gate.md` deliberately leaves both out; add them by decision.

## Where this leaves you

Your integration step is: **say the batch, then read one sentence.** The merge
itself is the gate's job, and the only judgement left is the one a machine
cannot make — which of two intents you meant.
