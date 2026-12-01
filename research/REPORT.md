# Report: hosting the agents and the builds

Status: 2026-11-29, revision 4. **All prices in USD** (source pages are EUR; converted at 1.08). What the work is, what a slot is, what a tree
costs, what can run in a container, which container build systems exist, what
each shape costs, how integration behaves when arrivals are spread out, and
what to build next. Evidence is cited to `../references/`; the long form is the
numbered note.

**What changed in revisions 2–4:** the laptop is out (it is the bottleneck, not
the fallback); the 10-sessions-a-month figure was my assumption and is now a
parameter; integration is modelled as arrivals over time rather than one batch;
per-task test selection and coverage change the gate's maths; staged containers
are evaluated; the 20 GB ceiling is costed against a real image plan; "one box" is corrected
— it was never decided; **and the fleet is scoped to the Linux/web development
loop, with Tauri/iOS on the release path** (`11-scope.md`). The agent-in-the-loop
question is answered separately: it is a product category now, the *admission*
is not (`12-prior-art.md`). **Revision 4 adds the chosen no-server architecture**
— Cloudflare Worker + Durable Object for loom, Cloudflare Sandboxes for the
agents, GitHub for the forge, queue and free public-repo checks, R2 for the cache
(`17-roles-and-costs.md`).

---

## 1. The work, and the unit

```
design 1–2 h        →  10–30 task specs, each with the verification it must write
run 2–4 h, away     →  build, test, verify, integrate; nobody at the desk
review by voice     →  what landed, what failed, what needs a decision
days off            →  the machine should cost nothing
```

Two units, and they are not the same thing:

- **a slot** is one job admitted at a time by one worker: one container, one
  worktree, one target dir, a fixed 2–4 core / 8–12 GiB reservation, held for the
  whole task including the agent's thinking time. Five slots is five concurrent
  jobs, whether that is five containers or one box with five workers.
- **a tree** is one build + test of one candidate: one task, plus ~20% retries.
- **a task** is one instruction plus the verification it must write: one agent
  run, one branch, one PR.
- **a session** is one sitting: design 1–2 h, then N tasks across S slots for
  2–4 h. It is the unit the owner says out loud, and the unit the report costs.

A slot is not a core and not a worker. The worker is the process that holds a
slot; the cores are what it uses while it builds.

**Scope:** the fleet builds the Linux/web development target. Tauri desktop,
iOS/Android SDKs and signing are release work on a Mac, deliberately outside the
fleet (decision 0002, sharpened in `11-scope.md`).

| tasks/session | 30–40 min each | slots for a 4 h window |
|---|---|---|
| 10 | 5–7 task-hours | 2 |
| 20 | 10–13 | 4 |
| 25 | 13–17 | **5** |
| 30 | 17–20 | 6 (5 leaves no slack) |

**Five is the floor; six is the safe number.** That is the sizing argument, and
it is about the deadline, not throughput.

Full note: `01-workload.md`, `09-sessions.md`.

## 2. The trees, counted

| sessions/month | candidates/session | trees/month (with retries) |
|---|---|---|
| 8 (2/week) | 25 | 240 |
| 16 (4/week) | 25 | 480 |
| 30 (daily-ish) | 25 | 900 |

Machine cost per tree at 16 sessions (480 trees):

| shape | $/month | $/tree, machine only |
|---|---|---|
| AX41 monthly, $64 | 64 | **$0.13** |
| AX41 hourly, 80 h | ~9 | **$0.02** |
| Fly machines + 40 GB volume | ~45 | **$0.09** |
| Cloudflare, 5 slots | ~69 | **$0.14** |

One tree costs **$0.10–$1.20 in tokens** (`05-model-cost.md`), so the machine is
2–10% of a tree. It is worth optimising only because it is the part that can be
capped.

## 3. What one tree costs a machine

| phase | cost |
|---|---|
| agent turns | 10–30 min, mostly waiting on a model; little local CPU |
| first build, cold target dir | 5–15 min |
| incremental rebuild after an edit | 10–60 s, ×20–40 per task |
| affected tests (selected) | 30–60 s |
| full suite | 1–5 min |
| in-diff property / model / proof checks | 1–10 min |
| mutation testing in diff | 20–40 min — the outlier |

The way to a **five-minute per-candidate bar** is not a faster machine; it is
not running the whole suite:

- **affected only**: `cargo nextest run -p <changed> -p <dependents>`, derived
  from `cargo metadata` and the diff;
- **changed lines only**: `cargo llvm-cov` with a floor on added lines, not on
  the repository;
- **mutants in diff**: `cargo-mutants --in-diff`, already bounded by the change;
- **one full run per landing**: the merged tree still gets the whole suite,
  which is what catches the interaction the affected set misses.

Selection makes the *candidate* cheap; the *merged tree* run stays complete. That
is the safety argument, and it is what makes section 6's queue stable.

Full note: `01-workload.md`, `06-verification.md`.

## 4. What can run in a container

**Any Linux image you can write a Dockerfile for.** Ubuntu 22.04 or Alpine base,
`apt-get` what you like, one long-lived entrypoint (no systemd). Docker-in-Docker
works; kernel modules and host hardware do not.

| layer | contents | size |
|---|---|---|
| base | debian-slim, git, curl, jq, ripgrep, build-essential, pkg-config, libssl-dev | ~1 GB |
| Rust | rustup, stable + nightly, clippy, rustfmt, sccache, nextest, mutants, llvm-cov | ~1.5–2 GB |
| verification | cargo-public-api, cargo-semver-checks, cargo-deny, Miri, Kani + CBMC | ~0.5–1 GB |
| web toolchain | node + pnpm; a browser only if E2E runs in the same image | ~0.3–1 GB |
| the agent | `pi`, `claude`, `codex`, `opencode` — one, pinned | ~0.2 GB |

Today's image (`deploy/worker.Dockerfile`) is the first two rows: ~1.5–2 GB.
With Tauri out of scope, `webkit2gtk`, `xvfb`, `patchelf` and the desktop link
step are gone — that was the 1–1.5 GB and the 2–4 GB of target dir.

**Fitting in 20 GB** is now comfortable rather than tight:

| item | size | how |
|---|---|---|
| image | **2.5–3.5 GB** | `rust:1.85-slim`, only the tools the bar runs |
| repo | 1–2 GB | shallow clone, no LFS |
| target dir | **3–6 GB** | `CARGO_PROFILE_DEV_DEBUG=0`, `CARGO_INCREMENTAL=0` |
| sccache local | 0–2 GB | bucket-backed |
| **total** | **7–12 GB** | 8–13 GB slack |

`CARGO_PROFILE_DEV_DEBUG=0` is still the lever: debuginfo is often half a debug
target dir and no agent reads it. Without it the same workspace is 8–15 GB —
inside 20 GB, but with no room for a second target dir.

Full note: `04-isolation.md`, `08-cloudflare.md`.

## 5. Staged containers: editor, build, test

Three containers instead of one is a **billing** optimisation, not a throughput
one:

| model | per task | why |
|---|---|---|
| one 2 vCPU / 8 GiB container, 40 min | $0.14 | memory is paid for while the agent thinks |
| editor (0.25 vCPU / 1 GiB, 25 min) + build (2 vCPU / 8 GiB, 15 min) | $0.12 | **~15–25% cheaper** under per-second billing |
| the same on a rented box | no change | memory is free between jobs; only complexity is added |

What stages buy regardless of price:

- **the model key never enters the build container** — the editor holds it, the
  build container gets no egress;
- **test shards** are just more containers with the same image, which is the
  cheap way to cut wall clock;
- **a smaller blast radius** for code the agent generated.

What they cost: the workspace has to move between them. Fly: a volume.
Cloudflare: a snapshot (beta, 20 GB). A box: a bind mount, free. If the move is
not cheap, three containers are worse than one.

**Verdict:** one container per slot on a box; editor + build split only where
memory is billed by the second; test shards are worth it everywhere.

## 6. Arrivals are a queue, not a batch

Thirty candidates do not appear at once. They are enqueued over the design hour
and finish over the next two, so the gate is a queue:

- arrivals: 25 over 4 hours ⇒ λ ≈ 6.25/h
- gate service: one merged-tree run at 12 min ⇒ μ = 5/h
- ρ = λ/μ ≈ **1.25** — unstable; the last candidate lands hours late

| change | μ | ρ | note |
|---|---|---|---|
| bar down to 5 min (affected-only) | 12/h | 0.52 | **the answer** |
| batch 4 arrivals per run | 16/h | 0.39 | needs a bisect on failure |
| two speculative lanes | 10/h | 0.63 | needs spare slots |

So the merge queue is stable **if and only if** the per-candidate bar is ~5
minutes. That is a stronger requirement than "fast enough", and it comes from
the queue.

The landing record should also name the **targets** the checks covered: "tested
on Linux/web; Apple not tested" is an honest claim, and a false sense of safety
is the alternative (`11-scope.md`).

The mechanism is not new: it is a **merge queue** (Zuul's gating, 2012; Bors;
GitHub's built-in queue, 2023; GitLab merge trains; Mergify's batching and
bisection). Off GitHub the queue is Zuul, GitLab's (Premium) merge trains, or
Gerrit's submit requirements; the commercial ones are GitHub-only
(`15-merge-queues.md`). What none of
them has is an *actor* to hand a red tree to, or a session to summarise 25 of
them (`15-merge-queues.md`). That is the delta, not the queue.

Batch-with-bisection still matters when arrivals cluster (a design hour produces
a wave). It does not weaken the invariant: the tree that lands is the tree that
was tested. It gives up attribution until the bisect. `specs/04-gate.md` says
serial landing; that should be reopened as a decision, not edited quietly.

Full note: `09-sessions.md`.

## 7. Where the containers run

### The build-system landscape

| family | examples | for loom |
|---|---|---|
| remote execution / cache protocols | BuildBuddy, EngFlow, Buildbarn, REAPI, `sccache-dist`, Cachix | **no** — cargo does not speak REAPI; `sccache` is the useful 80% and is already the plan |
| container build services / managed runners | Depot, Namespace, Blacksmith, Docker Build Cloud | **gate only** — they run a CI job, not an agent's 40 minutes |
| sandbox / VM per task | Cloudflare, Fly, Modal, E2B, Daytona, CodeSandbox | **yes** — this is the worker unit |

Sources: `../references/buildbuddy-pricing-2026-11-29.txt`,
`../references/depot-pricing-2026-11-29.txt`,
`../references/blacksmith-pricing-2026-11-29.txt`,
`../references/dagger-pricing-2026-11-29.txt`.

### The sandbox platforms

| | CPU | RAM | disk | persistence | cold start | $/core-h all-in |
|---|---|---|---|---|---|---|
| **Cloudflare** | 4 vCPU | 12 GiB | **20 GB** | ephemeral; snapshot (beta) / R2 | **1–3 s** | 0.10–0.13 |
| **Fly Machines** | shared → performance | 256 MB–4 GB+ | rootfs + **volume** | volume $0.15/GB-mo; stopped $0.15/GB-mo rootfs | seconds | **0.045–0.09** |
| **Modal** | 0.125 up (limit = request + 16) | request in MiB | disk billed as memory 20:1 | volumes, memory snapshots (beta) | seconds | **0.06–0.08** |
| **E2B** | 2–8 vCPU | 4–8 GiB | per-sandbox | persistent, ≤24 h | ~1 s | 0.08 |
| **Daytona** | per vCPU | per GiB | per GiB, persistent | volumes | ms–s | 0.10 |
| **Depot / GHA / Blacksmith** | CI runners | CI runners | sticky disk $0.50/GB-mo | CI-shaped | job start | 0.18 (Blacksmith $0.004/min) |

**Why not Modal?** Nothing disqualifies it: cheapest CPU of the group, honest
memory billing, Sandboxes and memory Snapshots. Two frictions, neither fatal —
no local disk worth the name (durable storage is a network Volume, which is the
wrong place for a target dir), and the agent loop, custody and gate are still
yours. It is a legitimate worker substrate.

**Why not E2B?** It is the closest product to this problem (a sandbox per agent,
24-hour sessions). With Tauri out of scope an 8 GiB sandbox now fits, so the
blocker moved to price and shape: Hobby is free credits but caps a session at
1 hour and 10 concurrent sandboxes; Pro is $150/month. For 40-minute tasks the
1-hour cap is just enough and the retry case is not — a trial, not a base.

**The one that fits a session best: Fly.** A volume survives the machine,
a stopped machine costs $0.15/GB-month of rootfs, machines start in seconds via
an API, and billing is per second. Five 4-hour machines plus a 40 GB volume for
20 sessions is ~$40. The target dir on a network volume is slower than NVMe,
so the design copies the workspace local at start and syncs back at the end.

Full note: `10-build-systems.md`.

### Fixed boxes and the hourly question

| option | cores | RAM | disk | $/month | catch |
|---|---|---|---|---|---|
| netcup RS 2000 | 8 dedicated | 16 GB | 256 GB | $44 | 12-month term; 16 GB caps slots |
| **Hetzner AX41** | 6c/12t | 64 GB | 2× 512 GB | $64 | $0 setup; $0.102/h |
| Hetzner AX42 | 8c/16t | 64 GB | 2× 512 GB | $107 | + $53 setup |

Hourly is three different products:

| product | stop paying? | disk survives? | starts in |
|---|---|---|---|
| Hetzner **dedicated** | only by cancelling | **no** | minutes–hours, not via API |
| Hetzner **Cloud** | delete it; powered-off still bills | snapshot or volume | ~1 min, API |
| **Fly** | stop the machine ($0.15/GB-mo rootfs) | **volume** | seconds |
| **Cloudflare** | sleep | snapshot (beta) / R2 | 1–3 s |

The arithmetic you spotted is right: $0.102/h against $64/month means a month of
hours is $73, so the monthly price is only ~12% better than always-on hourly. The
catch is that a dedicated server cannot be *paused* — cancelling deprovisions the
disk, there is no snapshot, and ordering is not instant. So the hourly answer for
a session is **Fly or Hetzner Cloud**, not the AX41 by the hour.

A session (5 hours, 25 candidates), 16 sessions/month:

| shape | per session | per month | catch |
|---|---|---|---|
| AX41 hourly, cancelled after | $0.51 | ~$8 | re-order + cold disk |
| Fly machines + volume | ~$2.50 | **~$39 + volume** | network volume for the target dir |
| AX41 monthly | $4.00 | **$64** | idle ~93% of the month, always ready |
| cloud server + snapshot | $0.54–1.62 | $9–26 | higher $/core; restore time |
| Cloudflare sandboxes | ~$4.00 | **~$65** | 20 GB; beta snapshots |
| **no server at all** (`17-roles-and-costs.md`) | **$3.70** | **$36–64** | 20 GB; beta DO policy |
| laptop | 0 | 0 | **out — it is the bottleneck** |

The crossover between a flat box and per-second compute is ~17–23 core-hours a
day. A session-shaped month (80–400 machine-hours) sits below it: per-second is
viable, Fly is the cheapest of the per-second shapes, and Cloudflare lands at
about parity with the flat box. What the box still buys is not price — it is
never waiting for a machine.

Full note: `02-hosting.md`.

## 8. The bill

Per tree, with retries: **$0.10 cheap, $0.35 mid, $1.20 strong**. At 480 trees a
month:

| | machine | model | total |
|---|---|---|---|
| Fly + cheap tier | $42 | $48 | **$90** |
| AX41 monthly + mid tier | $64 | $168 | **$232** |
| AX41 monthly + strong tier | $64 | $576 | **$640** |

"$50–100 a month" is therefore a **task-rate cap**. The machine is easy to keep
under $50; the model needs a per-worker spend cap and a deliberate tier choice.

Full note: `05-model-cost.md`.

## 9. Being told, not asking

For an owner who is away and speaking:

- **a session** as a first-class object: its tasks, one definition of done, one
  state, one ETA, one result;
- **a push** on completion, on a failure that needs a decision, on a gate that
  could not land — one webhook;
- **a sentence**: "22 of 25 landed; 3 failed (2 clippy, 1 test that cannot fail);
  1 needs a decision", generated from the event log.

The MCP door is already the right shape: read, enqueue, cancel, requeue — and no
tool that lands, because the gate lands.

## 10. Broker vs agent, and why this is the product

The distinction the whole design rests on:

| | **broker** (loom) | **agent** (pi, Claude Code, Codex) |
|---|---|---|
| holds | custody, a fence, a lease, an event log, the gate | the model, the tools, the permissions |
| does | hand out a job, take it back when the holder stops proving it is alive, record what happened, land what the merged tree proves | read the task, edit files, run commands, write tests |
| never does | think, edit code, decide if work is good | own a lease, push to `main`, land |

The market already sells the agent and the sandbox — hosted agents, and
"vendor loop, your sandbox" integrations (Devin Outpost, Cursor's self-hosted
session, Claude Managed Agents, OpenAI's self-hosted environment). What it does
not sell is **admission**: a bar that cannot be widened by the candidate, a
fence that refuses a late writer, and a merged tree that is the only thing that
lands (`12-prior-art.md`). That is why this is worth building and small enough
to build.

That split is what makes **flexible agents in Thread Flow** possible: the agent
is a parameter, the guarantees are the substrate. Add an agent, or swap one,
without re-earning the trust. The part that matters is the build/verify
primitive — the hardest capability, because it is where "the agent says it worked" has to become
"the merged tree was tested".

What the product surface therefore is: a **session** of agent work with
evidence — which checks ran, on which tree, what landed. That is what renting a
sandbox does not give you, and it is the part worth building rather than buying.
The same substrate later runs review, fuzz, migration and preview-deploy: each is
a command, a bar and a gate.

## 11. What to do next

The chosen shape is **G0 — no server** (`17-roles-and-costs.md`): GitHub is the forge,
the queue and the checks; Cloudflare is the broker and the containers; R2 is the
cache; nothing is yours to patch.

1. **One sandbox, one build.** A Worker starts a `standard-3` sandbox with Rust
   and `pi`, checks out the real repository, builds it. Record: start time, cold
   build, RSS, target-dir size, `sccache` hit rate against R2.
2. **The same task twice.** Warm cache, cold target dir. If the second run is not
   3–5x faster, the 20 GB architecture does not hold and the host comes back.
3. **Port the rules, not the binary.** `loom-core`'s fence, expiry and selection
   become TypeScript with the same tests; `loom-store` becomes a Durable Object's
   SQLite; the lander is deleted, because GitHub's queue lands.
4. **One task end to end.** Enqueue, sandbox, agent edits, push `job/<id>`,
   Worker opens the PR, Actions runs the bar, the merge queue lands. Time it,
   price it.
5. **Five at once, then twenty-five.** The semaphore, the DO alarm that keeps
   instances alive (code inside a sandbox is not "activity"), and the sentence.
6. **Make the bar five minutes** with affected-only selection. The queue in
   section 6 does not stabilise otherwise.

## 11a. The pipeline

The end-to-end shape, spelled out in `18-workflow.md`: a **conversational intake**
that produces an issue through an **agent-run issue gate** (a rubric, private to
the owner), a **mechanical PR gate** (the bar, in CI or in loom's Check App), a
**fresh fix agent** on red, and **GitHub's queue** to land. The gates are not the
same kind of thing: the issue gate is a judgement because nothing can check "a
good issue" mechanically; the PR gate must not be, because an agent judging its
own work is the failure the gate exists to prevent.

## 11b. The GitHub fork

A cheaper architecture exists and is worth naming: agents push branches, open
PRs, and GitHub's merge queue gates them; `loom` keeps only the broker and the
session. It deletes the gate, the candidate queue and most of the fence. The checks can
run on a self-hosted runner for nothing; what costs money is the queue itself,
which for a **private** repository requires GitHub Enterprise Cloud (GitLab's
equivalent is Premium). It is only safe if the required
check comes from **a specific GitHub App** rather than the PR's own YAML — the
same rule as reading the bar from `main`. If that is adopted, `loom`'s gate is either
removed, or kept as the **check provider** for GitHub's queue — the Prow shape,
where the queue is GitHub's and the checker is yours (`16-github-agents.md`).

One caveat on the word "kept": loom has **31 tests and has never run a real
job**. The tests are the asset, the binary is unproven. Porting the fence and
the gate's tests to TypeScript is cheaper than porting an operated system, and
that is the honest price of the no-server shape (`17-roles-and-costs.md`).

## 12. What is and is not decided

Decided, in the plan's briefs:

- a broker, not an agent runtime (`0001`);
- a Linux fleet, Apple on the release path (`0002`).

**Not decided:** "one box, one owner". That phrase appears inside 0001's
rejection of Kubernetes as a rationale, not as an accepted constraint. The
topology — one box, hourly boxes, or sandboxes — is open, and the product
ambition (agents in Thread Flow) makes it more open, not less.

## 13. What would change this

- **Tauri or an Apple target back in the development loop.** The image doubles,
  the target dir doubles, and the 20 GB story goes back to tight.
- **The build needs more than 8 GiB even web-only.** E2B and Cloudflare's
  `standard-3` are out; the box or a Fly volume is the answer.
- **A browser E2E suite in the bar.** Add ~1 GB of image and 1–2 minutes per
  tree; keep it in a separate shard if it gets slower.
- **Sessions of 30 tasks in 2 hours.** Six slots is not enough; widen the
  machine, do not shrink the bar.
- **Daily sessions.** Above ~20 core-hours a day the flat box wins and the
  hourly story stops mattering.
- **A second user.** Then the broker needs a second machine for failover, and
  `specs/02-leases.md`'s `SKIP LOCKED` note becomes a requirement.

---

## 14. The owner's job is authority, not work

Three things are the owner's and no one else's: **the bar** (what counts as
done), **the priorities** (what runs first), and **the intent** (when two
landings mean different things and the tests cannot tell). Everything else —
retesting, rebasing, bisecting, quarantining a flake, opening the fix task — is
an actor inside the system. If the owner ever does one of those by hand, the
session path is incomplete, not the owner's job.

The only question that can reach a person is a **parked choice**, and even
unanswered it does not block the session (`13-integration.md`).

## 15. Necessary, or neurotic?

The necessary list is short: a worktree per job, a bar owned by the repository,
the gate, a queue for arrivals, a session with one push, and a fence if workers
can die. Everything else — speculation, batching, multi-tenant, a UI, a plugin
system — is deferrable, and `14-necessary.md` gives a measurement that decides
it instead of an opinion. The research earned its keep by changing the answer
four times (scope, substrate, hourly product, per-candidate bar); the risk is
not the gate, it is building a fleet before a session.

## Provenance

- Prices: `../references/`, all fetched 2026-11-29, index in
  `../references/INDEX.md`.
- Assumptions and arithmetic: the numbered notes, each with its own "what would
  change this".
- Nothing here is a decision. A decision is a dated file in
  `plan/issues/`, and this report is the argument for one.
