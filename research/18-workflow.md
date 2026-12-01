# Your workflow, step by step

Status: 2026-11-29. The workflow as you described it, corrected in three places,
with where each step runs, what it costs, and what has to be written.

## The flow

```
design ──▶ issue gate ──▶ approved issue ──▶ dispatch
                                                │
                                                ▼
                                    worker agent in a sandbox
                                                │
                                                ▼
                                          branch + PR
                                                │
                                    ┌───────────┴───────────┐
                                    ▼                       ▼
                              CI on the PR            merged-tree check
                              (fast feedback)         (the one that lands)
                                    │                       │
                                    └────── red? ───────────┘
                                                │
                                                ▼
                                    fix task → new agent
                                                │
                                          green → merge → email
```

| # | step | who acts | where it runs | cost |
|---|---|---|---|---|
| 1 | design the work, draft issues | you + design agent | your machine | tokens only |
| 2 | approve the issue (is it specified, testable, scoped?) | evaluator agent | GitHub Action on `issues`, or a sandbox | **$0** on a public repo |
| 3 | label `approved`, notify | bot / GitHub | GitHub + a webhook | $0 |
| 4 | dispatch to an agent | loom | Worker + Durable Object | $5/mo |
| 5 | do the work: edit, run tests, iterate | worker agent | **Cloudflare Sandbox** (2 vCPU / 8 GiB / 16 GB) | **$0.15**/task |
| 6 | push `job/<issue>` and open the PR | worker + Worker | sandbox + GitHub API | $0 |
| 7 | CI on the PR | GitHub Actions | GitHub-hosted, 4 vCPU / 16 GiB / 14 GB | **$0** (public) |
| 8 | the check that lands: the merged group | GitHub merge queue | GitHub-hosted, fresh VM | **$0** (public) |
| 9 | red → a fix task with the failing output | loom | Worker + a new sandbox | **$0.09**/fix |
| 10 | merge | GitHub queue | GitHub | $0 |
| 11 | notify: merged, or needs a decision | loom | webhook → email | $0 |
| 12 | session summary, if you asked for a batch | loom | Worker/DO | $0 |

## Three corrections to the flow

**0. There are two gates, of different kinds.** The gate on the *issue* is a
readiness gate — is the work defined, sized, and does it say how it will be
verified. The gate on the *PR* is the landing gate — does the merged tree pass
the bar. They should not share a name: the first is an agent's judgement with
your override, the second is a machine's.

**1. "CI passes, it's in" is two checks, not one.** The check on the PR is
feedback for the agent; it runs on the branch. The check that *lands* runs on the
**merged group** — the branch merged onto current `main` with everything queued
ahead of it. Passing the first is necessary and not sufficient; the merge queue
runs the second. This is the whole reason the queue exists.

It also means the PR needs **auto-merge armed when it opens**, or a bot that adds
it to the queue. Otherwise "CI passed" sits there until someone clicks merge, and
that someone is you.

**2. "Another agent works on it more" is a new task, not the same agent.** The
first agent is gone, and that is fine — the fix task carries what it needs:

- the branch and the PR,
- the failing check's output (the log tail, not the whole log),
- the rule that **the bar is not its to change**,
- a cap — two fix attempts, then the issue is labelled `needs:human`.

The handoff is the subtle part: the new agent gets a branch with commits it did
not write and a log it did not see. Two things make it work — **the branch is the
state**, so nothing has to be re-explained except the target, and **the failure
is the prompt**: the failing output plus the issue's definition of done, not
"try again". Without both, attempt 2 is a random walk and the cap only bounds the
waste.

That is the difference between a self-healing queue and an infinite loop with a
bill attached.

**3. "An agent would add to the mechanical checks" is right, with one rule.** The
agent writes the verification — property tests, a model harness, the test that
would fail if the code were wrong — and that becomes part of the branch. It is
**additive only**: the bar (`.loom/bar`) and the workflow files are code-owned by
you, so a candidate cannot weaken them. A second, read-only reviewer agent can
then ask the one question CI cannot: *does this test fail if I revert the
change?* That is the cheapest guard in the whole system.

## What the issue gate has to demand

Most of the quality is decided before an agent starts. The gate should reject an
issue that does not have:

- a **definition of done** in observable terms;
- a **verification plan** — what test, property or proof proves it;
- **non-goals** — what must not change;
- the **surface delta** — new public items, if any;
- a **size** that one agent can hold (if it needs three files' worth of context
  per sentence, split it).

An issue that passes but lacks a verification plan will produce a green PR with
a test that cannot fail. That is the failure mode the gate exists to prevent.

## The words, so the numbers mean something

| word | definition | derived |
|---|---|---|
| **task** | one issue handed to one agent: one branch, one PR | what you write |
| **tree** | one build + test of one candidate; a fix attempt is another tree | what a machine does |
| **slot** | one agent running at a time: one sandbox, 2 vCPU and 8 GiB held for its duration | capacity |
| **session** | one sitting: design 1–2 h, then N issues across S slots for 2–4 h | what you say out loud |

A session of 25 issues is **30 trees** (25 + 20% fix attempts) and **~20 task-hours**
of work. "Trees/month" is `sessions × issues × 1.2` — a derived number, never a
target.

## Cost by volume

16 sessions a month is four a week. Mid-tier tokens ($0.35/task), public repo so
the checks are free.

| sessions/mo | issues each | tasks | trees | machine-hours | infrastructure | tokens | **total** |
|---|---|---|---|---|---|---|---|
| 4 | 25 | 100 | 120 | 75 | $22 | $42 | **$64** |
| 8 | 25 | 200 | 240 | 150 | $40 | $84 | **$124** |
| 16 | 25 | 400 | 480 | 300 | $72 | $168 | **$240** |
| 30 | 25 | 750 | 900 | 563 | $131 | $315 | **$446** |
| 16 | 10 | 160 | 192 | 120 | $32 | $67 | **$99** |

Infrastructure per task lands at **$0.16–0.18** including the fix attempts, the
$5 Worker and the R2 bucket; the tokens are 2–4x that. Cheap-tier tokens
($0.10/task) divide the token column by 3.5.

## How many agents at once, and what it costs

Same 25 issues, 40-minute tasks, 4-hour window. **Concurrency does not change
the money** — the same 20 task-hours are bought either way — it changes the wall
clock and the cache.

| slots | wall clock | machine-hours | infra | cache: cold builds | build-minutes |
|---|---|---|---|---|---|
| 1 | 16.7 h | 17 | $2.50 | 1 | 80 |
| 3 | 5.6 h | 17 | $2.50 | 3 | 90 |
| **5** | **3.3 h** | 17 | $2.50 | 5 | 100 |
| 10 | 1.7 h | 17 | $2.50 | 10 | 125 |

Five slots is the number that fits a 4-hour window. Ten finishes faster and costs
the same money, but starts ten cold builds at once — about 11% more compute for
2x less wall clock, which is usually a trade worth taking on a deadline.

## Does the shared cache help?

Yes, in this order of magnitude:

| what | cold | warm | note |
|---|---|---|---|
| dependency build, one task | 8 min | **2–3 min** | sccache in R2, shared by every sandbox |
| the agent's own edit → build | 30–60 s | 10–20 s | local sccache inside the sandbox |
| whole task (25 tasks/session) | 40 min | **30–35 min** | ~20% cheaper |

Three things to know before relying on it:

- **sccache is content-addressed, not cooperative.** Five agents that start
  together compile the same crates *at the same time*; nobody hits, everybody
  builds. The cache pays off on the *second* pass and for later tasks in the
  session, not the first wave.
- **The bucket is shared across sessions.** Session 2 starts warm for anything
  session 1 built; the cold build is paid once per repository change, not once
  per session.
- **The target dir is not shared, and must not be.** Each sandbox has its own
  ephemeral disk; `sccache` is what stands in for a warm `target/`, and it is why
  the 20 GB architecture works at all.

So the practical move: **warm the cache once before the session** — a single
`cargo build` of `main` in a throwaway sandbox ($0.15) — or just accept that the
first task of the first session is the cold one. After that, 5-wide is nearly as
cheap as 1-wide.

## What has to be written

Ordered by what unblocks the workflow, not by what is interesting:

1. **The worker sandbox image** — Rust + the agent CLI + sccache pointed at R2, a
   checkout, and `job/<issue>` on the way out. Without this nothing else matters.
2. **The issue gate** — a workflow (or a small Worker) that evaluates an issue
   against the five demands above and applies a label. ~50 lines of prompt and a
   label transition.
3. **The dispatcher** — loom: `issues.labeled` → create a task → start a sandbox
   → cap concurrency (five) → lease and fence so a dead sandbox is retried and a
   late one is refused. The fence rules are ~300 lines, ported from `loom-core`
   with their tests.
4. **The PR handoff** — the Worker opens the PR with a template: what changed,
   which checks ran, what was not verified, the surface delta. The template is
   what you will actually read in the email.
5. **The failure handler** — `workflow_run` red on a `job/*` branch → a fix task
   with the log tail and the no-weakening rule; two attempts; then `needs:human`.
6. **The notifier** — one webhook, one email: merged, red after retries, or a
   decision needed.
7. **The check App** — optional at first (Actions runs the bar), required the day
   the repository is public and `.github/workflows/**` is editable by a
   contributor. Then the ruleset requires `loom/bar` from the App.

Not needed, and deliberately deleted: the lander, the candidate queue, the merge
logic, the reaper timer, the landing table.

## What the loop looks like from your side

You design and draft for 1–2 hours. You read the issue-gate verdicts (a line
each, or a label). You leave. Some hours later you get one email: what merged,
what failed twice, what needs a choice. You open a PR only when the email says a
decision is needed — never to merge.

That is the whole interaction. The machine does the rest, and the only authority
you keep is the bar, the priorities, and the intent.
