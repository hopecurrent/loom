# Is anyone talking about the merged tree?

Status: 2026-11-29. Answers: **is "ten green branches, red together" a problem
other people have, and is the gate a known idea or a personal invention?**

## They are. It has a name

The idea is old and well documented, under three names: **gating**,
**speculative merging**, and **the merge queue**.

| who | what | where |
|---|---|---|
| **Zuul** (OpenStack, 2012) | "a gating system should always test each change applied to the tip of the branch exactly as it is going to be merged"; its *dependent pipeline* tests changes in parallel, assuming the ones ahead succeed, and retests if one fails | https://zuul-ci.org/docs/zuul/latest/gating.html |
| **Bors / bors-ng** | the "main branch never breaks" bot, and the canonical illustration: pull request 1 renames a function, pull request 2 calls it, each green, together red | https://raw.githubusercontent.com/bors-ng/bors-ng/master/README.md |
| **GitHub merge queue** (2023) | FIFO groups; a temporary `gh-readonly-queue/{base}` branch that merges the PR with everything ahead of it; required checks run on that; the group merges only if green; configurable group size and build concurrency | https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue |
| **Mergify, Graphite, Aviator** | commercial merge queues with exactly the features this note proposed: batching, fastest-failure bisection, flaky-test quarantine | https://mergify.com/product/merge-queue, https://graphite.dev/features/merge-queue |

Bors itself is deprecated *because* GitHub shipped the built-in queue, which is
the clearest sign the problem is mainstream.

So: `crates/loom/src/gate.rs` is not an invention. It is the same idea as a
GitHub merge queue, self-hosted, with the bar read from `main` and the landing
recorded. That is good news — it means the design is validated by a decade of
practice, and the risk of being wrong about the mechanism is low.

## What the existing queues assume, and this one cannot

They all assume **a human-authored pull request**:

- a PR exists, a person wrote it, and a person is waiting;
- checks are the repository's CI, triggered by a *merge group* event;
- the queue is a GitHub feature, so the remote is GitHub;
- one PR is one intent, and a review has already happened.

This fleet breaks all four: the branches are agent-authored, the remote is not
GitHub (it is a self-hosted git endpoint), the bar is a file in the repository
rather than a CI workflow, and 25 branches arrive in an afternoon with no review.

What that changes in the mechanism is small — the loop and the invariant are the
same — and what it changes outside it is large: **custody** (a died worker must
not overwrite a newer attempt) and **the session** (one unit of 10–30 tasks with
one sentence). Neither is a merge-queue feature, because neither exists when a
human opens one PR at a time.

## What is genuinely new here, honestly

Not the gate, not speculation, not batching, not bisection, not flake handling.
All four are shipped by Mergify. New, or at least unusual together:

1. the tasks are **agents**, so a failure has an *actor* to hand the fix to;
2. the bar is **the repository's own file**, read from `main`, on a box you run;
3. the unit is a **session** with a deadline and one spoken summary;
4. **the verification is part of the task**, not a CI workflow someone else owns.

Point 1 is the interesting one: a merge queue hands a red result to a person; this
one can hand it to the agent that caused it, as a new job. That is the only place
this design does something the commercial queues structurally cannot.

## The buy-or-build answer, sharpened

- **On GitHub, with CI**: buy the merge queue. It is built in, and it does this.
- **Not on GitHub**: the queue is a product you cannot use, and the mechanism is
  small — merge, test the merged tree, land or reject, with a record.
- **With agents**: even a perfect merge queue ends at "a human looks at the PR".
  The piece that is missing is the loop from a red landing back to the agent that
  caused it, and the session that summarises 25 of those.

So the honest position is: **the gate is table stakes, not the moat.** The moat
is the session, the evidence, and the fact that the actor who fixes a red tree is
the agent that broke it.

## Where else you can get one

| queue | forge it needs | self-hosted | off-GitHub remote | parallelism |
|---|---|---|---|---|
| **GitHub merge queue** | GitHub | no | no | FIFO groups, group size + build concurrency |
| **GitLab merge trains** | GitLab, **Premium/Ultimate** | yes | GitLab only | tests A, A+B, A+B+C in parallel; a failure restarts the rest |
| **Zuul** | Gerrit, GitHub or GitLab driver | **yes** | **yes, any of the three** | dependent pipeline: speculative execution, retest on failure |
| **Gerrit** submit requirements / whole topic | Gerrit | yes | Gerrit only | topic submitted as a unit, rechecked on submit |
| **Prow / Tide** (Kubernetes) | GitHub API | yes | GitHub only | batches PRs into one tested set |
| **Mergify, Graphite, Aviator** | GitHub | no | no | batches, fail-fast bisection, flake quarantine |

Sources: https://docs.gitlab.com/ci/pipelines/merge_trains/,
https://zuul-ci.org/docs/zuul/latest/drivers/index.html,
https://gerrit-review.googlesource.com/Documentation/config-submit-requirements.html,
https://mergify.com/product/merge-queue.

If the remote stays a plain git endpoint, the only serious off-the-shelf option
is **Zuul** — it has drivers for Gerrit, GitHub and GitLab, and its "gating"
semantics are the closest thing in the industry to this gate. What it costs to
adopt:

- a scheduler, one or more executors, **Nodepool** to launch the workers, and a
  ZooKeeper ensemble — a system, not a service;
- jobs as Ansible playbooks, configuration as YAML with tenants and pipelines;
- a forge that speaks a driver: Gerrit, GitHub or GitLab, not "some git URL".

For one repository, one owner and one box, that is more moving parts than the
gate itself, and it still has no custody, no fence and no session. Switching the
remote to GitLab buys merge trains, but it is a Premium feature and a migration.

So the honest list is: **GitHub queue (if you move to GitHub), GitLab merge
trains (if you move to GitLab and pay), Zuul (if you adopt a system), or your
own (what exists).** Every commercial queue is GitHub-only.

## Does GitHub assign an agent to fix a failing check?

Not as a built-in product. What exists is three pieces you compose:

| piece | what it does | limit |
|---|---|---|
| **Copilot coding agent** | assigned to an issue or pull request; edits, runs, opens a PR, responds to review | a person (or API call) assigns it; not triggered by a red check |
| **Agentic Workflows** (GitHub Next) | a natural-language workflow compiled to Actions YAML, triggered by repository events, with read-only tools and safe outputs (at most one PR) | engine-neutral (Copilot, Claude Code, …), but it is a workflow you write and maintain |
| **Copilot Autofix** | proposes a fix for a **code-scanning/security alert** | scoped to security alerts, not a failing test or lint |

Sources: https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent,
https://githubnext.com/projects/agentic-workflows/,
https://docs.github.com/en/code-security/code-scanning/managing-code-scanning-alerts/responsible-use-autofix-code-scanning.

You *can* wire the loop: `on: workflow_run` failure → an agentic workflow → an
agent that reads the failing log, pushes a fix, and lets the merge queue retest.
That is the same idea as the fix task in `13-integration.md`, and it is real.
What it is not:

- **per-session.** It triggers per workflow run, so twenty-five candidates
  produce twenty-five independent loops with no shared queue, no order, no ETA
  and no summary;
- **bar-aware.** It reacts to a CI job failing, not to "the merged tree failed
  after our 4th landing this afternoon";
- **owned.** The policy lives in YAML in the repository the agent is editing.

So the answer is: the *actor* half is available on GitHub, the *session* half is
not, and the piece that connects them — one queue, one order, one sentence — is
the part still missing.
