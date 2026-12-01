# Cloudflare Sandboxes: the serverless answer, priced

Status: 2026-11-29. Answers: **could the fleet run without owning a build
machine, and what would that cost?**

## So what

Yes, and it is a real contender — it was missing from the first pass, not
rejected. Cloudflare sells the exact thing this fleet needs: a Worker starts a
microVM, runs commands, keeps files, mounts a bucket, and stops billing when it
sleeps. The broker can even stay in Rust on a €5 box, so "no build server" does
not have to mean "rewrite loom".

The catch is not capability, it is the shape of the bill: **Cloudflare charges
for provisioned memory and disk while an instance runs, and CPU only while it
works.** An agent that spends 20 minutes waiting on a model pays 20 minutes of
RAM. That is fine at 20 tasks a day and becomes the dominant line at 100.

## Why it was not in the first pass

Two reasons, one honest and one structural:

- **The source set was too narrow.** I pulled hosting, CI and sandbox vendors,
  and Cloudflare appeared only as *R2 pricing*, not as a compute platform. The
  `/containers` and `/sandbox` docs were never fetched. That is a research
  gap, not a judgement — the same gap would have missed Fly Machines and
  Modal as agent hosts too (Modal did make it in; Fly did not).
- **The framing was inherited.** the plan's first brief says "a lease broker,
  not an agent runtime" and "one dedicated box"; the survey priced boxes and
  compared them to per-minute CI, which quietly assumed the box. A requirement
  of "no build server" changes the question, and that requirement was not in
  the brief.

The rest of this note is the evaluation that should have been there.

## What it is

Two things under one name, both reached from a Worker:

| piece | what it is | source |
|---|---|---|
| **Containers** | a Linux microVM with its own kernel and network, an image you provide, `exec`, streaming output, background processes, snapshots (beta), R2 mounts | https://developers.cloudflare.com/containers/, https://developers.cloudflare.com/containers/platform-details/limits/ |
| **Sandboxes** | a Durable Object that owns one container and one workspace, addressed by name, with an inactivity timeout, snapshots, and R2 mounts | https://developers.cloudflare.com/sandbox/, https://developers.cloudflare.com/sandbox/concepts/lifetime/ |

The property that matters for trust: **each instance is a microVM with its own
kernel**, not a shared-kernel container. That is the isolation level
`04-isolation.md` said would cost money and throughput — here it is the default
and the throughput cost is the bill.

Also in the box, and directly useful:

- **Credentials stay in the Worker.** The sandbox never holds the model token;
  the Worker adds it to outbound requests through AI Gateway. That is stronger
  than today's `--env-file` API key in the worker container.
- **The agent can be Pi.** There is a first-party guide that runs
  `@earendil-works/pi-coding-agent` in a sandbox with a model from AI Gateway
  (https://developers.cloudflare.com/sandbox/coding-agents/pi/).
- **Egress is a per-sandbox allowlist** (`enableInternet: false`, outbound
  rules), which is `ISO-network` as a first-class feature.

## The fit, part by part

| loom part | on Cloudflare |
|---|---|
| HTTP door | a Worker fetch handler |
| store + the one custody transaction | a Durable Object per repository, SQLite-backed, single-writer by construction |
| reaper | a DO alarm; the fence advances exactly where `loom-core` says |
| worker shim | `container.start()` + `exec()` + snapshot/restore |
| cache | an R2 bucket; sccache has an R2 backend |
| gate | the same container, cloning `main`, merging the candidate, running `.loom/bar` |
| MCP door | a Worker endpoint |

`loom-core` is pure and stays. `loom-store` is not: it is Rust over SQLite, and
a Worker cannot use it as a library. So there are three shapes, and they are
not equally expensive:

- **F1 — all-Cloudflare.** The broker becomes a Worker + Durable Object; the
  store is rewritten in TypeScript and the custody tests ported. The cleanest
  operationally, the most expensive in work, and it gives up the tested Rust
  broker.
- **F2 — broker stays, compute moves.** `loom` keeps running on a €5–6/month
  VPS (or the laptop); the *fleet* is Cloudflare sandboxes, R2 is the cache,
  AI Gateway holds the model key. **No build server**, no rewrite of the
  broker, and `specs/` is unchanged. This is the shape to consider first.
- **F3 — hybrid.** T0/T1 on sandboxes, the nightly mutation run on an hourly
  box that exists for the night. Cheap for T2 (a night is ~8 hours, €0.76),
  but the target dir is cold every night.

## The bill

Rates, from https://developers.cloudflare.com/containers/pricing/. Workers Paid
is $5/month and includes 25 GiB-hours of memory, 375 vCPU-minutes, and 200
GB-hours of disk.

| line | rate |
|---|---|
| vCPU, active | $0.000020/vCPU-second = **$0.072/vCPU-hour** |
| memory, provisioned while running | $0.0000025/GiB-second = **$0.009/GiB-hour** |
| disk, provisioned while running | $0.00000007/GB-second = **$0.000252/GB-hour** |
| egress | $0.025/GB after 1 TB |

A `standard-2` instance (1 vCPU, 6 GiB, 12 GB) therefore costs **$0.129/hour**
while it exists, of which only $0.072 is CPU. A `standard-4` (4 vCPU, 12 GiB,
20 GB) costs $0.100/vCPU-hour *if* all four cores are busy, and far less if they
are not.

The consequence, in one line: **an idle instance is still billed**, and the
agent's thinking time is exactly that
(https://developers.cloudflare.com/sandbox/concepts/lifetime/). At 12 GiB, 20 minutes of
waiting is $0.036; at 100 tasks a day that is $108/month of RAM for a model to
think.

## A month, priced

Cloudflare's bill is **linear in core-hours**; the box's is flat. So the honest
comparison is by core-hour, not by tree:

- Cloudflare, all-in: **$0.10–0.13 per core-hour** (CPU $0.072 plus provisioned
  memory and disk; the low end assumes a 4-vCPU instance saturated, the high
  end a smaller instance with idle RAM).
- The box: **$0.0146 per core-hour** (€59 for 6 cores × 730 hours), paid
  whether or not it is used.

| core-hours/day | Cloudflare @ $0.10 | Cloudflare @ $0.13 | box (B) |
|---|---|---|---|
| 8 | $24 | $31 | **$68** |
| 20 | $60 | $78 | **$68** |
| 66 | $198 | $257 | **$68** |
| 133 | $399 | $519 | **$68** (or $136 at two boxes) |

The crossover is **~17–23 core-hours a day**. Below it Cloudflare is cheaper
*and* you own no machine; above it the box wins by 3–8x.

Translated into trees, that depends on a number this repository does not
actually have yet:

| reading of "one tree" | lean tier (100 trees/day) | heavy tier (100 trees/day) |
|---|---|---|
| ~0.67 core-h (5/40 min on one core — the repo's 8 and 66 CPU-h figures) | 66 core-h/day → **$200–260** | |
| ~5.3 core-h (40 min on 8 cores) | | 533 core-h/day → **$1,600–2,100** |

Either way, at 100 trees a day the box is cheaper. The table also shows why
this cannot be settled on price alone: **the same repository is 8x more or less
expensive depending on which reading is true, and Cloudflare charges for it
while the box does not.** `bench/measure.py` reporting core-hours per tree is
the decision gate, not the price list.

For the shape the user actually described — no build server, moderate volume —
the answer lands here:

| load | reading | F2 monthly (sandboxes + $5.49 broker + ~$1 R2) | box (B) |
|---|---|---|---|
| lean, 20/day | 0.67 core-h | **$17** | $68 |
| lean, 100/day | 0.67 core-h | **$30** | $68 |
| heavy, 20/day | 0.67 core-h | **$45** | $68 |
| heavy, 100/day | 0.67 core-h | **$205** | $68 |
| heavy, 100/day | 5.3 core-h | **$1,600** | $272 (four boxes) |

Two things that table does not show:

- **At 100 trees/day the model bill is $300–$3,600** (`05-model-cost.md`), so
  the difference between F2 and the box is 5–10% of the total at the low
  reading. If not owning a build server is worth that, the arithmetic says it
  is affordable; if the cap is genuinely $50–100 all-in, the task rate is what
  has to move, not the provider.
- **The heavy tier is the expensive one on Cloudflare** because it is CPU-bound
  and the box is flat. If the bar stays lean, F2 sits at $30 for 100 trees a
  day, which is inside the ideal budget.

## What breaks

| limit | value | why it matters |
|---|---|---|
| instance size | **4 vCPU, 12 GiB, 20 GB** per instance (account default, raise on request) | one Rust link fits 12 GiB; a Tauri link is the case to test |
| disk | 20 GB, image included | toolchain (~2–4 GB) + repo + a 5–20 GB target dir is at or over the line. **This is the limit most likely to disqualify it** |
| snapshots | 20 GB, 30-day TTL, **public beta**, root fs only | the only way to keep a warm target dir; no processes, no mounts |
| inactivity | ≤ 6 h; code inside does **not** count as activity | a build running with no incoming request is stopped unless a DO alarm keeps the instance alive |
| uptime | "does not guarantee that an instance runs for a set time" | a link can die on a platform event; the fence makes that survivable, the cache makes it annoying |
| scheduling policy | Durable Object policy is **public beta** | the whole shape rests on a beta |
| outbound body | 100 MiB per request | pushes and artifact uploads must be chunked (git push of a large branch is fine; a 15 GB tarball is not) |
| egress | 1 TB/month, then $0.025/GB | 100 jobs × 15 GB of cache sync would cross it; incremental sync will not |
| language | Workers run JS/Wasm; the DO's SQLite is not reachable from a Rust crate | F1 is a rewrite of `loom-store`, not a port |

## What it gets right that the box does not

- **No machine to patch, fill or back up.** The disk-full failure that
  `design/architecture.md` calls the main risk is not a thing you can cause.
- **Scale to zero between bursts.** A week with no work costs $5, not $68.
- **The reaper is an alarm.** No timer unit to install and forget; this is the
  one part of `deploy/` that most deserves to disappear.
- **The model key never enters the sandbox.** A Worker adds it at the edge; a
  compromised or confused agent cannot read it out of the environment.
- **MicroVM isolation by default**, with a per-sandbox egress allowlist.
- **R2 is the same account as the cache**, so the cache bucket and the compute
  are one bill and no cross-cloud egress.

## Verdict

- **If the queue is ≤ ~25 heavy trees/day (or ≤ ~200 lean), and a build server
  is the thing you do not want to own: take F2.** It is $17–$45/month, no
  machine, and the Rust broker survives untouched.
- **If the queue is 100+ heavy trees/day and $200/month is not worth the ops
  saving: the box is still the answer** (idea B), and the Cloudflare note
  becomes the answer to "what happens when the queue is quiet or the box
  dies".
- **F1 only if you are willing to rewrite `loom-store` in TypeScript** and
  re-prove the custody tests there. The spec does not change; the proof does,
  and that is the expensive part.
- **Do not choose Cloudflare for the heavy tier at volume and expect it to be
  cheap.** It is 3–8x the box there. Choose it for the shape of the bill, not
  the size of it.

## Sources for this note

- https://developers.cloudflare.com/sandbox/: the two sandbox environments
- https://developers.cloudflare.com/sandbox/sdk/concepts/containers/index.md: processes, isolation,
  the "cannot load kernel modules" limit
- https://developers.cloudflare.com/sandbox/sdk/configuration/dockerfile/index.md: base images and what an
  image may install
- https://developers.cloudflare.com/sandbox/platform/limits/ — subrequest limits, RPC
  transport
- https://developers.cloudflare.com/sandbox/concepts/lifetime/ — inactivity, snapshots,
  mounted buckets
- https://developers.cloudflare.com/containers/,
  https://developers.cloudflare.com/containers/platform-details/limits/,
  https://developers.cloudflare.com/containers/pricing/,
  https://developers.cloudflare.com/containers/faq/index.md: instance types, rates,
  cold starts, ephemeral disk
- https://developers.cloudflare.com/durable-objects/platform/pricing/: the Durable Object side
- https://developers.cloudflare.com/sandbox/guides/docker-in-docker/ (Docker inside a sandbox)
- https://developers.cloudflare.com/sandbox/coding-agents/,
  https://developers.cloudflare.com/sandbox/coding-agents/pi/ (Pi and the vendor-run loops)

## What to measure before deciding

1. **The real target dir size and peak RSS of the link.** If a Tauri debug
   target dir is 15 GB and RSS peaks at 9 GiB, `standard-4` fits and the whole
   argument holds. If it is 25 GB, Cloudflare is out for the heavy tier.
2. **Snapshot restore time for a warm workspace.** If restoring 10 GB takes
   longer than the cold build it saves, the snapshot is not the cache.
3. **The share of a task that is model wait.** That percentage is the bill
   difference between sandboxes and a box, and it is the number `bench/`
   should report next to `build.edit`.

## What a Worker can host in this design

A Worker is a front door, not a build machine. It has no filesystem, no
subprocess, and no `git`; SQLite is available only inside a Durable Object, from
JavaScript. That decides the placement:

| part | where it runs | why |
|---|---|---|
| the forge, the queue, the checks | **GitHub** | repository, PRs, merge queue, hosted runners |
| **ingress for webhooks** | **Cloudflare Tunnel** → the box | GitHub needs a public HTTPS endpoint; a tunnel needs no open ports |
| sccache | **R2** | content-addressed, shared with the laptop and the box |
| **loom (Rust)** | **the box** | it runs `git`, `cargo`, the agent, and keeps SQLite on disk |
| the check provider | **the box** (same binary) | it must execute the bar on the merge group |
| agent compute, later, without a box | Cloudflare Sandboxes | 4 vCPU / 12 GiB / 20 GB per instance |
| the broker, later, without a box | Worker + Durable Object | **requires rewriting `loom-store` in TypeScript** |

So: `loom` does not run on a Worker today, and moving it there is not a hosting
change — it is a rewrite of the store and the process-spawning half, for a
workload that needs a disk and a toolchain. The Cloudflare pieces that pay for
themselves now are the **tunnel** (free) and **R2** (a euro or two); the
Sandboxes piece is the "no machine at all" option, and the Worker+DO piece is
only worth it if the broker ever has to outlive the box.

## A container is not a cloud

A container is a process on a Linux kernel. "Cloud" only says *whose* machine the
kernel is. So there are three placements, not two:

| placement | whose machine | who runs the container | what you administer |
|---|---|---|---|
| your laptop | yours | you | everything (and it is the bottleneck) |
| a rented host (AX41, Fly machine) | rented, yours to administer | you, via Docker | the OS, Docker, `loom`, the tunnel |
| a managed sandbox (Cloudflare, E2B, Modal, Daytona) | theirs | them, via an API | nothing; you call `exec` and pay per second |

"Agents in containers, in the cloud, with nothing of mine to host" is the third
row. It is a real option, and it moves the constraints rather than removing them:

- **caps become the design**: 4 vCPU / 12 GiB / **20 GB** on Cloudflare; 8 GiB and
  24-hour sessions on E2B; Modal has no local disk worth the name;
- **disk is ephemeral**, so the workspace is restored per task (snapshot, volume,
  or a tarball from R2) and the warm target dir is no longer free;
- **`loom` still has to live somewhere.** A broker that receives webhooks and
  holds custody is long-lived and small: a €5 VPS, or a Worker + Durable Object
  (which means rewriting `loom-store` in TypeScript). There is no fourth place
  to put it;
- **the check provider** is either a sandbox per merge group (12 minutes, 20 GB)
  or GitHub's hosted runners — and on a public repository those are free.

So "no host" is achievable, at ~$40–60/month for the containers plus €5 for the
broker, and with the 20 GB ceiling as the thing to measure first. "A host" is the
same architecture with the broker and the workers on one rented machine, at
~€8–59/month and no per-second surprises. Neither is more "cloud" than the other;
the difference is who patches the kernel.
