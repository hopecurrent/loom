# The roles, and what each one costs

Status: 2026-11-29. Vendor-agnostic. Six roles, each a capability with options;
a cost model in USD with the dials exposed; and the one thing that is not a
choice (the queue comes with the forge).

All prices converted at 1.08 from the EUR source pages and marked with the note
they came from. Re-check them before committing money.

## The words, first

| word | meaning | how it maps |
|---|---|---|
| **task** | one instruction (a spec file) plus the verification it must write. One agent run, one branch, one PR | the unit the owner writes |
| **tree** | one build + test of one candidate. 1 task → 1 tree, plus a retry or a rebase | what a machine actually does |
| **slot** | one concurrent admission: one sandbox or container, one task at a time, 2–4 cores and 6–12 GiB held for its whole duration | capacity |
| **session** | one sitting: design 1–2 h, then N tasks across S slots for 2–4 h | the unit the owner says out loud |

So a session of **25 tasks** on **5 slots** is ~**30 trees** (25 + 20% retries)
and ~20 task-hours of work. "Trees per month" is `sessions × tasks × 1.2`; it is
a derived number, not a target.

## The cost model

Per task, when the compute is billed per second:

```
cost = (c · t/60 · 0.072)        # active vCPU-hours
     + (m · t/60 · 0.009)        # provisioned GiB-hours
     + (d · t/60 · 0.000252)     # provisioned GB-hours
```

`t` = wall-clock minutes for the task, `c` = active vCPU average, `m` = GiB
provisioned, `d` = GB of disk. The dials are exactly the things that change
between a lean check and a heavy verification run:

| mode | t | c | m | d | per task | 25-task session |
|---|---|---|---|---|---|---|
| **lean** (fast bar, no mutants) | 15 min | 1.5 | 6 | 12 | **$0.045** | **$1.13** |
| **typical** (build + suite + properties) | 40 min | 2 | 8 | 16 | **$0.15** | **$3.68** |
| **heavy** (adds mutants in diff) | 60 min | 3 | 12 | 20 | **$0.30** | **$7.50** |
| hypothetical Tauri (out of scope) | 90 min | 4 | 12 | 20 | $0.54 | $13.50 — and the disk does not fit |

Monthly infrastructure (compute + $5 Workers/plan + ~$1 cache), by session count:

| mode | 8 sessions (240 trees) | 16 sessions (480 trees) | 30 sessions (900 trees) |
|---|---|---|---|
| lean | **$15** | **$24** | **$40** |
| typical | **$35** | **$65** | **$116** |
| heavy | **$66** | **$126** | **$231** |

Two conclusions survive every scenario:

- **the machine is 2–10% of a tree's cost**; the model is the rest
  ($0.10–$1.20 per task). At 16 sessions, typical mode is $65 of compute and
  $48–$576 of tokens.
- **the dial is concurrency, not size.** Five sandboxes at once for 4 hours is
  20 machine-hours; ten is 40. There is no machine to fill, so there is no
  packing problem — just a semaphore.

If the checks run in GitHub Actions instead (public repo), the per-task compute
above is only the agent's own loop, and the bar is **$0**; the typical row drops
to ~$0.10/task (~$2.60/session).

## The six roles, and the options

Each row is a capability you can buy from more than one place. The constraint
column says where the choice is actually narrow.

### 1. Forge: the repository, PRs and the queue

| option | queue included | USD | constraint |
|---|---|---|---|
| **GitHub** (org, public repo) | yes, free | $0 | public + org-owned; private needs Enterprise Cloud |
| GitLab (self-managed) | merge trains, Premium | ~$29/user/mo | Premium tier |
| Gitea / Forgejo | **no queue** | $0 (self-hosted) | you build the queue (what loom's gate is) |
| Gerrit | submit requirements / whole topic | $0 | a different review workflow |
| Zuul (over Gerrit/GitHub/GitLab) | yes, the reference implementation | $0 licence | a system: scheduler, executors, Nodepool, ZooKeeper |

The queue is not sold separately from the forge. That is the only genuinely
narrow choice in the whole table.

### 2. Checks: running the bar on a candidate

| option | spec | USD | note |
|---|---|---|---|
| **GitHub-hosted, public repo** | 4 vCPU / 16 GiB / 14 GB, fresh VM | **$0**, unlimited | the reason to be public |
| GitHub-hosted, private | 2 vCPU / 8 GiB / 14 GB | $0.006/min | 14 GB disk is the limit |
| Larger runners | configurable vCPU/disk, custom images | per minute, size-dependent | lifts the disk ceiling |
| Self-hosted runner | your machine | $0 minutes | you patch the kernel — rejected here |
| **loom as the check** (App) | your binary, bar from `main` | the box/sandbox it runs on | closes the YAML hole |
| Buildkite / Depot / Namespace | CI runners in their containers | $0.18/core-h class | a CI product, not a queue |

### 3. Compute: one sandbox per task

| option | shape | USD | persistence |
|---|---|---|---|
| **Cloudflare Sandboxes** | 4 vCPU / 12 GiB / 20 GB max | $0.072/vCPU-h + $0.009/GiB-h + disk | ephemeral; snapshot (beta) or R2 |
| Fly Machines | shared → 8 perf cores, RAM to ~32 GiB | ~$0.045–0.09/core-h | **volume**; stopped machine $0.15/GB-mo |
| Modal | request in cores/MiB | ~$0.06–0.08/core-h | volumes, snapshots (beta) |
| E2B | 2–8 vCPU / 4–8 GiB | ~$0.08/core-h | persistent sandbox, ≤24 h |
| Daytona | per vCPU/GiB | ~$0.10/core-h | persistent storage |
| nominal host (AX41) | 6c / 64 GB / 1 TB | $64/mo or $0.102/h | **local disk**, free when idle |

### 4. Cache: sccache and artifacts

| option | USD | note |
|---|---|---|
| **Cloudflare R2** | 10 GB free, $0.015/GB-mo, free egress | S3 API; `sccache` supports it |
| Backblaze B2 | $6.95/TB-mo | free egress up to 3x stored |
| S3 / GCS | $0.023/GB-mo | the default everyone else is priced against |
| none | $0 | cold builds; 3–5x slower iterations |

### 5. Broker and session: the long-lived part

| option | USD | note |
|---|---|---|
| **Worker + Durable Object** | $5/mo | SQLite in a DO; needs TypeScript |
| Fly app / Deno Deploy | $0–5/mo | a small always-on process |
| tiny VPS | ~$5/mo | a server (rejected: maintenance) |
| GitHub Actions cron + state in R2 | $0 | no webhooks, no live session; a poller |

### 6. Ingress: reaching the broker from GitHub

| option | USD | note |
|---|---|---|
| **Cloudflare Tunnel** | $0 | public HTTPS, no open ports |
| Fly / Render / Railway URL | included | if the broker lives there |
| ngrok | $0–8/mo | fine for a trial |

## The one thing that is not a choice

The **queue** is inside the forge. Everything else — compute, cache, broker,
ingress — is a menu. So the real decision is:

- **public repo on GitHub**: free queue, free checks, and the checks run in a
  place you do not control. The bar's YAML is in the repo, so it needs
  CODEOWNERS, or loom as the App-sourced check.
- **private repo**: the queue costs a plan (GitHub Enterprise Cloud, or GitLab
  Premium, or Zuul's operations). At one user the plan is cheap in absolute
  terms and expensive in migration.

## What is not being done, precisely

Earlier I wrote that the unusual part of the sandbox platforms is "keeping the
agent and the check in the same place, and that's the part you're not doing".
The second half was badly worded. What it means:

These platforms sell *one* environment where the agent edits **and** the build
runs — GitHub's runners do the build, the agent does the edit, and neither knows
about the other. This design **splits** them: the agent runs in a sandbox, the
bar runs in GitHub Actions. That split is normal, it is what CI has always done,
and it buys the free public-repo checks. What it loses is a shared warm
environment (two cold starts instead of one) and the ability to hand a red check
to the agent that caused it. Neither is fatal; both are worth knowing.

## One environment, or two?

The question is fair, because one environment is what you *want* for the agent:

- the same workspace, the same `target/`, the same toolchain — so edit → build →
  test is 10–60 seconds, not a checkout and a cold build;
- the agent sees its own failures and fixes them in the loop, which is most of
  what makes a candidate green before it is ever pushed;
- nothing is transferred, copied or restored between stages.

That is not in dispute. What is in dispute is whether that environment should be
the one that **decides**, and there it loses on three counts:

1. **Reproducibility.** The agent's sandbox has accumulated state: a warm target
   dir, an installed tool, a modified file, a fix applied by hand. A green there
   does not prove that a fresh clone of the landing tree is green. The gate's own
   requirement is exactly that — `GATE-truth` — and only a clean room can show it.
2. **Authority.** The agent can edit `.loom/bar`, the test config, or the test it
   is judged by. If the bar runs in the workspace the candidate controls, the
   candidate grades itself. A check has to read the bar from `main` and run in an
   environment the candidate did not prepare.
3. **Blast radius.** A build runs `build.rs`, proc macros and tests — arbitrary
   code. In the agent's sandbox that code sits next to the model key and the git
   credential. In a CI runner it sits next to a read-only token and no secrets, or
   next to nothing at all.

So the split is not "two environments for the work". It is **one workspace for
the work and one clean room for the verdict**:

| | the workspace | the clean room |
|---|---|---|
| who | the agent | CI, or loom's check App |
| state | warm, accumulated, fast | fresh clone of base + candidate |
| bar | whatever the agent runs locally | read from `main` |
| credentials | model key, job-scoped git token | read-only, short-lived |
| cost | sandbox minutes | free on a public repo |

The costs of splitting are real and small: a 12-minute wait for the verdict
instead of instant feedback, and a second cold build unless both use the same
`sccache` bucket in R2 — which they can, and should.

The one case where one environment is enough is a single trusted tenant with no
model key inside the sandbox, the check driven from a protected ref, and the bar
read from `main`. That is not one environment — it is a clean room with the
agent living in it, and it is more work to build than the split.

## Loom's status, honestly

`loom` has **31 tests and has never run a real job**. The worker shim is
specified and unproven; the gate's tests are the strongest part, and they are the
specification of the fence and the land, not evidence that the fleet works.

That changes the port calculus in the chosen architecture: a rewrite of
never-operated Rust into TypeScript is cheaper than it sounds, because the tests
are the asset and the binary is not. Port `loom-core`'s fence and expiry with
their tests; delete the lander (GitHub's queue does it); write the session fresh.

## The first experiment, in order

1. **One sandbox, one build**, on the real repository. Record start time, cold
   build, RSS, target-dir size, and the first `sccache` hit rate against R2.
2. **The same task twice.** Warm cache, cold target dir. If it is not 3–5x
   faster, the 20 GB/ ephemeral-disk architecture does not hold.
3. **One task end to end**: enqueue → sandbox → agent edits → push `job/<id>` →
   PR → checks → queue lands. Time it and price it against the table above.
4. **Five at once, then twenty-five.** The semaphore and the alarm that keeps a
   sandbox alive (code running inside is not "activity"). Success is the same
   time and cost per task at 5 as at 1.

## What would send this back to a host

- cold-cache iterations more than 2x slower than a local disk;
- a target dir that does not fit beside the image in 16 GB;
- sandbox starts that take minutes;
- the platform stopping a build mid-link despite the alarm;
- a ported custody test that the Rust version passed and the TypeScript does not.
