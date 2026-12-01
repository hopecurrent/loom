# The GitHub-shaped architecture: agents as contributors

Status: 2026-11-29. Answers: **could the whole thing be "agents push branches,
open PRs, GitHub queues and gates them", and what breaks if it is?**

## So what

Yes, and it is the smallest architecture on the table. It deletes the gate, the
candidate queue, the landing record and most of the fence, and replaces them
with GitHub's merge queue and branch protection. What it does not delete is the
part GitHub has no concept of: **five agents at once, one session, one sentence.**

The one thing that cannot be left to the PR is the policy. A test that forbids
editing the workflow YAML can be deleted by the same PR that needs it. That is
`GATE-bar-source` in GitHub clothing, and it has a GitHub-shaped answer.

## What you get, and what you give up

| | GitHub does it | loom does it |
|---|---|---|
| merge one at a time, tested as merged | **yes** (merge queue, merge groups) | yes |
| the queue is FIFO, batched, retested on a moved base | **yes** | partially |
| a late push cannot land over a newer attempt | **mostly** (the queue re-tests a changed head) | fence |
| branch protection, required checks, audit log | **yes** | no |
| the bar cannot be widened by the candidate | **only with the rules below** | `GATE-bar-source` |
| five agents, one task each, one session | **no** | yes |
| a place to run a 40-minute Rust build | **Actions, at $0.006/min** | yes |
| one sentence at the end | **no** | yes |
| cache and target dir that survive a task | 10 GB cache, no persistent disk | yes |

Two corrections to the sketch:

- **push to the same branch, not a new PR.** A follow-up commit on the PR's
  branch keeps its place in the queue and its history. A new PR per failure
  re-enters the queue, duplicates the review, and loses the "one task, one
  branch" mapping. This is also what Copilot's coding agent does.
- **the agent still needs a runner.** GitHub runs CI; it does not run your agent
  unless you run it as an Actions job, which means the agent's thinking time is
  billed per minute too.

## Protecting the policy, in three strengths

| strength | mechanism | what it stops | what it does not |
|---|---|---|---|
| weak | a test that asserts `.github/workflows/` is unchanged | an accidental edit | the PR deletes the test |
| medium | required status checks, by name | deleting or renaming a check (a missing check blocks the merge) | editing the check to `exit 0` under the same name |
| **strong** | a required check that must come from **a specific GitHub App** | the agent producing the check by editing YAML: your app runs the bar from a protected ref and reports under its own identity; a check from any other source refuses the merge | nothing relevant |

The strong rule is a real GitHub feature: in a ruleset you can require a status
check **from a specific app** — "any person or integration with write permissions
can set the state of any status check, but you can select an app as the expected
source of status updates" (https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets). Pair it
with a code-owner requirement on `.github/workflows/**` and "dismiss stale
approvals", and a policy change needs the owner, while everything else does not
(https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

That is the same idea as reading the bar from `main`: **the checks that judge a
change must not be supplied by the change.**

## What it costs

At 25 tasks a session, 40 minutes each, all in Actions:

| line | per session | per month (16 sessions) |
|---|---|---|
| agent + build job, 2-core | 1,000 min × $0.006 = **$6** | ~$96 |
| merge-queue CI, 25 × 12 min | 300 min = **$1.8** | ~$29 |
| Actions included credit | −$12–18 | −$12–18 |
| **total** | ~$8 | **~$110** |

Against Fly (~$40) or an hourly box (~$8), that is 3–13x the machine cost, and it
buys zero ops. The 2-core default is the usual objection for Rust: larger runners
cost more per minute, and a self-hosted runner brings you back to owning a box.

## The honest fork

If you adopt this, three things become true:

1. **`loom`'s gate is redundant** for this repository. It is a re-implementation
   of a queue GitHub gives away. Keeping both means two places that decide "it
   landed", which is worse than either.
2. **The broker's job shrinks to**: hand out tasks to agents, keep five of them
   honest, and know when the session is done. No candidates, no landing, no
   `main`.
3. **The session becomes the whole product.** GitHub cannot say "22 of 25 landed,
   3 failed, 1 needs a decision" — it has no unit above the pull request.

That is a decision worth writing down: *is the queue bought or built?* The
research says it can be bought; the cost is ~$110/month and a forge migration,
and the gain is that the hard, well-trodden half is not yours to maintain.

## If the remote stays yours

The architecture above assumes the remote is GitHub. If it is not, the queue is
Zuul (`15-merge-queues.md`) or your own, and the same policy problem has the same
shape: the check must come from outside the change. Loom's `GATE-bar-source` is
already that rule; the GitHub App is just a different way to enforce it.

## The line to remember

A PR-based agent architecture is *sufficient* if the queue is GitHub's and the
policy is app-enforced. It is *not* sufficient for five agents in one afternoon,
because the unit of work is a PR and the unit of the afternoon is a session.

## Put the CI where it belongs, not the agent

Three placements, and only the third is expensive:

| what | where it should run | why |
|---|---|---|
| the agent | **your box** (or Fly) | it needs a workspace, a warm target dir and 40 minutes; Actions gives a clean 2-core box and no persistent disk |
| the checks | **your box, reporting to the forge** — a self-hosted runner | self-hosted runner minutes are not billed; the box is already there for the agents |
| the queue and the policy | the forge | it is the one thing that is genuinely hard to keep correct |

So the answer to "do I put my agent in Actions?" is no. Put the *runner* there —
a self-hosted runner is one binary on the same box, it executes the bar in a
container, and it reports the check to GitHub. The agent never leaves the box.

## The thing that is actually expensive

Not the minutes. **The queue is bundled with the forge's plan, and for a private
repository it is bundled with the expensive one:**

- GitHub merge queue: "available in any public repository owned by an
  organization, or in **private repositories owned by organizations using GitHub
  Enterprise Cloud**" (https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue). A private
  repo on Team or Free does not have it.
- GitLab merge trains: **Premium** tier
  (https://docs.gitlab.com/ci/pipelines/merge_trains/).
- Mergify, Graphite, Aviator: GitHub-only, per-seat, and still need the repo on
  GitHub.
- Zuul: free, and a system to operate.

So there is no "queue as a service" you can point at a remote you already have.
It comes with a forge whose plan you pay for, or you run the loop yourself.

Costed for one user and a private repository:

| way to get the queue | licence/plan | compute | notes |
|---|---|---|---|
| keep the remote, run the gate | **$0** | your box | already built; ~1k lines to maintain |
| GitHub merge queue | Enterprise Cloud per seat | your self-hosted runner, or $0.006/min | needs a forge migration and the plan |
| GitLab merge trains | Premium per seat | your runner | migration + plan |
| Zuul | $0 | your executors | scheduler, Nodepool, ZooKeeper, Ansible jobs |
| Mergify / Graphite / Aviator | per seat | your CI | GitHub-only, so the migration is still required |

Which makes the honest conclusion: **the CI minutes were never the problem, and
renting the queue means renting a forge.** At one user the plan is cheap in
absolute terms, but it buys a migration and a dependency in exchange for
maintaining a gate you already have and that already has tests.

## What "checks on a self-hosted runner" looks like

Three pieces, none of them a subscription:

**1. A workflow that names your machine.**

```yaml
# .github/workflows/bar.yml
on: [pull_request, merge_group, workflow_dispatch]
jobs:
  bar:
    runs-on: [self-hosted, linux, x64]
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - run: bash -euo pipefail .loom/bar
```

**2. A runner process on the box**, registered against the repo or the org with
a token, tagged `self-hosted,linux,x64`
(https://docs.github.com/en/actions/concepts/runners/self-hosted-runners). One job per runner with `--ephemeral`,
started fresh per job, so a job cannot see the previous one's files. It is the
same binary for every job; the isolation comes from the container it runs in
(`--cpus`, `--memory`, a volume for `/srv/work`).

**3. GitHub reports the status under the "GitHub Actions" app.** Self-hosted
runner minutes are not billed — the job runs on your machine, and GitHub only
dispatches and records it.

So the shape is: GitHub dispatches, your box executes, GitHub records. The
minute cost is zero; the compute is the box you already have.

### What this does not fix

- **The workflow still comes from the pull request.** An agent can edit
  `.github/workflows/bar.yml` to `exit 0`, and the check keeps its name and goes
  green. CODEOWNERS on that path with a required code-owner review is the
  practical fix; a required workflow pinned to a protected ref is the strong one.
- **A self-hosted runner on a public repository is a liability.** A fork's pull
  request can execute on your machine; GitHub's own guidance is not to attach
  self-hosted runners to public repositories without approval gates and
  ephemeral, isolated runners. If the repository goes public, this is the reason
  to keep the runner on a container with no network and no credentials.

### The version that keeps your gate

Instead of the workflow, your own binary can be the check provider:

- GitHub pushes a temporary `gh-readonly-queue/{base}/pr-…` branch for each merge
  group (https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue);
- `loom gate` watches those refs (or receives the webhook), merges and runs the
  bar **from `main`**, and posts a check run under its own App identity;
- the branch ruleset requires that check from that App.

That is the Prow/Tide shape, it is the same loop `gate.rs` already implements,
and it removes the YAML hole entirely: the checks are not defined in the
repository the agent edits. It also means the queue is GitHub's and the checker
is yours — the one combination that is both cheap and safe.

## How dispatch works

No inbound port. The runner registers with a one-hour token —
`config.sh --url … --token …` — and then keeps an **outbound** connection to
GitHub, long-polling for a job. GitHub hands it one job at a time; the runner
executes the steps locally, streams the log back, and reports the result. That
is why a box behind Tailscale or NAT can run it with no firewall change.
`--ephemeral` makes the runner take one job and deregister, so the next job gets
a fresh process and a fresh workspace
(https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/add-runners).

## Forks, and why a public repo is different

On a public repository **anyone can fork it and open a pull request from the
fork**. A fork PR is a normal PR whose head lives in someone else's copy of the
repository. GitHub treats it as less trusted:

- workflows triggered by a fork PR get a **read-only** `GITHUB_TOKEN` and **no
  secrets**;
- runs from first-time contributors need a maintainer's approval before they
  start, and an approval request expires after 30 days;
- an approval to run is not an approval to merge — the checks still have to pass
  (https://docs.github.com/en/actions/managing-workflow-runs/approving-workflow-runs-from-public-forks).

The consequence is blunt: **a self-hosted runner attached to a public repository
can be made to execute a stranger's code on your machine** unless approval is
required and the job runs in a container with no credentials and no network.
That is the reason the "agent on the box, checks on the box" shape is safe only
while the repository is private, and a reason to keep a public repo's checks in
GitHub-hosted runners instead.

## The webhook, and where the result goes

```
merge group created
        │
        ▼
GitHub  ──webhook (X-Hub-Signature-256)──▶  your endpoint (loom)
                                                │
                            fetch gh-readonly-queue/{base}/pr-…
                            merge, run the bar read from main
                                                │
        ┌───────────────────────────────────────┘
        ▼
POST /repos/{owner}/{repo}/check-runs      (GitHub App installation token)
     { name, head_sha: <group head>, status: "completed",
       conclusion: "success" | "failure", output, details_url }
        │
        ▼
GitHub's merge queue, which was waiting on that required check
        │
        ▼
   merge the group, or drop it and re-form
```

The important part: **nothing watches the gate's local state.** The gate's own
database is its audit trail; the *signal* must be a check run bound to the merge
group's `head_sha`, because that is what the queue reads. Two consequences:

- the check run API is **GitHub Apps only** — `POST …/check-runs` is not
  available to OAuth apps or user tokens
  (https://docs.github.com/en/rest/checks/runs);
- the ruleset must require that check **from that App**, or an agent's PR can
  post a status with the same name from the Actions app and satisfy it.

## The Check App, concretely

"Loom's Check App" is not a separate service with a UI. It is two things:

**1. An identity on GitHub.** A GitHub App, installed on the org (or the one
repository), with the minimum permissions: `checks: write`, `contents: read`,
`pull_requests: read`, `metadata: read`. It authenticates by signing an RS256 JWT
with its private key (WebCrypto in a Worker can do this), exchanging it for a
one-hour installation token. Only a GitHub App can create check runs —
`POST /repos/{owner}/{repo}/check-runs` is closed to OAuth apps and user tokens
(https://docs.github.com/en/rest/checks/runs).

**2. A handler that owns one lifecycle.** A check run is a row attached to a
commit SHA, with a name, a status and a conclusion:

```
check run  name: "loom/bar"   head_sha: <merge group head>
  queued ──▶ in_progress ──▶ completed{success|failure} + output + details_url
```

The loop is: GitHub delivers a `merge_group` (or `pull_request`) webhook → the
handler verifies `X-Hub-Signature-256` → creates the check run `in_progress` on
the head SHA → **executes the bar somewhere** (a Cloudflare sandbox, a Fly
machine, anything that can run `git` and `cargo`) → updates the run to
`completed` with the failing check's output and a link to the log in R2.

So the App is the *identity and the bookkeeping*; the *execution* is a sandbox
that comes and goes. In the no-server shape they are separate pieces: the Worker
holds the key and the check runs, a Cloudflare Sandbox runs the command. Nothing
long-lived is needed beyond the Worker.

What it buys, and nothing else does:

- the ruleset can require `loom/bar` **from that App**, so an agent editing
  `.github/workflows/` cannot satisfy it;
- the bar is read from `main` by the checker, so a candidate cannot widen it;
- the check is attached to the merge group's head, so it judges the merged tree,
  not the branch.

What it costs to build: App registration and key storage, JWT signing,
installation-token refresh, one webhook route, two check-run calls, and a
sandbox runner. That is a few hundred lines, not a product.

The simplest alternative is to let GitHub Actions run the bar in the PR's
workflow: zero code, but the check is defined by the repository the agent edits,
so it needs CODEOWNERS on `.github/workflows/**` and a required review — and a
public repository makes that a permanent review chore. The App is what makes the
policy boring.

## What Prow and Tide are

**Prow** is Kubernetes' own CI system for GitHub: a set of services (hook for
webhooks, plank for pods, crier for reporting, deck for the UI) that run tests on
your own cluster and report them to GitHub.

**Tide** is its merge-queue component. It is a pool manager for PRs that match a
configured query: it retests them when they meet the criteria, batches several
into one tested set, ensures each is tested against the current base, keeps a
GitHub status context saying what is missing, and merges when the batch is green.
It was written in 2017 to replace `mungegithub`'s Submit Queue, and it runs one
instance for dozens of repositories (https://raw.githubusercontent.com/kubernetes-sigs/prow/main/site/content/en/docs/components/core/tide/_index.md).

It matters here because Tide is the reference implementation of exactly the shape
above — **the queue is GitHub's, the checker is yours** — and it is open source
if you would rather adopt a merge queue than write one. What it does not have is
an agent as the actor, or a session as the unit.

## What a hosted runner actually is

A fresh VM per job, destroyed after it. That is the whole model: no state, no
disk that survives, no inbound network, no warm anything unless you fetch it.

| | public repo | private repo |
|---|---|---|
| Linux x64 | **4 vCPU / 16 GB / 14 GB SSD** | 2 vCPU / 8 GB / 14 GB SSD |
| Linux arm64 | 4 vCPU / 16 GB / 14 GB SSD | 2 vCPU / 8 GB / 14 GB SSD |
| macOS | 3-core M1 / 7 GB, or 4-core Intel / 14 GB | same |
| Windows | 4 vCPU / 16 GB / 14 GB SSD | 2 vCPU / 8 GB / 14 GB SSD |
| `ubuntu-slim` | 1 vCPU / 5 GB, **container**, 15-min job cap | same |

And the price flips with visibility: standard runners are **free and unlimited on
public repositories**; on private ones they draw from included compute and are
then billed per minute.

(https://docs.github.com/en/actions/reference/runners/github-hosted-runners,
https://docs.github.com/en/actions/reference/limits, https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)

What it can do: Docker and service containers, a job matrix up to 256 jobs,
concurrency groups, OIDC tokens to a cloud, secrets, artifacts, and a cache
service of **10 GB per repository** (configurable, billed beyond that, entries
evicted after 7 days without access).

What it cannot do, and these are the limits that matter here:

| limit | value | why it matters |
|---|---|---|
| job execution | **6 hours** | fine for a 12-minute bar; not a session |
| single-CPU runner | **15 minutes** | the cheap label is unusable for Rust |
| disk | **14 GB SSD** | image + toolchain + repo + target dir is 9–11 GB with `debug=0`; tight, and no second one |
| cache | 10 GB/repo, tarball API | not a filesystem: do not put a target dir in it; put `sccache` in R2 instead |
| state | none | every check rebuilds from scratch unless the cache is warm |
| networking | outbound only | no service can reach in; no SSH |
| GPU | none on standard; larger runners only | — |

**Larger runners** remove the CPU/RAM/disk ceiling at a higher per-minute rate:
configurable vCPU and disk, custom images, static IPs, runner groups,
autoscaling, and GPU options (https://docs.github.com/en/actions/concepts/runners/larger-runners).
Pricing is per-minute and size-dependent, so check the calculator rather than
carry a number.

### What that means for checks-only

- The 4-core public-repo runner is a reasonable bar machine: `fmt`, `clippy`,
  `nextest`, the property tests, `debug=0`. It is cold on every run, so the bar
  must be fast *and* the cache must be somewhere better than Actions' 10 GB.
- The 14 GB disk is the tight bit, not the CPU. Without `debug=0` the target dir
  alone can be 10 GB and the check dies on disk.
- A session of 25 candidates means ~50 runs (branch + merge group): 2-core at
  $0.006/min is ~$3.60 a session, or free on a public repo. That is the number
  that made the plan the expensive part, not the minutes.

## What loom keeps, if the queue and CI move to GitHub

The boundary moves, but it does not disappear. Loom stops being the thing that
lands; it remains the thing that **runs the session** and, optionally, the thing
that **supplies the check**.

| | before | after |
|---|---|---|
| custody, lease, fence | loom | **loom** — a dead worker still must not overwrite |
| slots: worktree, target dir, cache, caps | loom | **loom** |
| the agent command, per task | loom | **loom** |
| session: 10–30 tasks, ETA, one push | not built | **loom** |
| opening the PR, pushing the branch | — | **loom** (GitHub API) |
| watching checks, turning a red into a fix task | — | **loom** |
| running the bar on the merged tree | loom gate | GitHub Actions **or** loom as check provider |
| the merge queue, serialisation, batching | loom gate | **GitHub** |
| the landing record, audit | loom store | **GitHub** |
| the bar itself | the repo | the repo (unchanged) |

So the deletion list is the lander: `land`, the "move main" path, the candidate
queue's ordering, and the store's landing columns. The keep list is the broker
and the session, plus a new adapter: *push a branch, open a PR, poll the check,
feed a failure back as a new task*.

### The check-provider variant, which is the one to prefer

If loom posts the merged-tree check itself (the Prow shape in this note), two
things get better at once:

1. **The YAML hole closes.** The bar comes from `main`, the check comes from
   loom's App, and a ruleset requires that check from that App. An agent editing
   `.github/workflows/` changes nothing that is required.
2. **A public repository stays safe.** Loom's checks run on **merge groups**,
   which only contain pull requests a maintainer queued — not on every fork PR.
   A stranger's PR cannot execute on the box; only what you chose to queue can.

That is the combination worth building: GitHub owns the queue and the record,
loom owns the session and the check, and the box never runs untrusted code.
