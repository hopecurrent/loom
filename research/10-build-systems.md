# Container build systems, and the sandbox platforms

Status: 2026-11-29. Answers: **if the container is the build unit, what already
exists to run it, and why not Modal or E2B?**

## So what

There are three different things sold as "container build", and only one of them
is the unit this fleet needs.

| family | examples | what it actually does | for loom |
|---|---|---|---|
| **remote execution / cache protocols** | BuildBuddy, EngFlow, Buildbarn, REAPI, `sccache-dist`, Cachix | run *compile actions* on someone's workers and cache the results; the build system must speak the protocol | **no**, unless the repository moves to Bazel/Buck2. Cargo does not speak REAPI |
| **container build services / managed runners** | Depot, Namespace, Blacksmith, Docker Build Cloud, Actuated | run a CI job or a `docker build` in their container, billed per minute | **partly**: fine for the gate, wrong for the agent loop |
| **sandbox / VM-per-task platforms** | Cloudflare, Fly Machines, Modal, E2B, Daytona, CodeSandbox | give you a running Linux box in seconds, per second, that you can exec into | **yes**: this is the worker unit |

The distinction matters because the first family is an *optimisation of a build*,
the second is a *CI product*, and the third is *compute*. Loom needs compute plus
a cache, and it needs the agent loop and the gate to stay its own. Buying the
second family means moving the gate into someone else's YAML; buying the first
means changing the build system of the product to speed it up, which is a much
larger decision than hosting.

## The sandbox platforms, side by side

| | CPU | RAM | disk | persistence | cold start | $/core-hour (all-in) |
|---|---|---|---|---|---|---|
| **Cloudflare** | up to 4 vCPU | 12 GiB | 20 GB | ephemeral; snapshot (20 GB, beta) or R2 | **1–3 s** | $0.10–0.13 |
| **Fly Machines** | shared-cpu-1x … performance | 256 MB – 4 GB+ (RAM $6/GB-mo) | rootfs + volumes | **volume** ($0.15/GB-mo); stopped machine $0.15/GB-mo rootfs | seconds | ~$0.045–0.09 |
| **Modal** | 0.125 cores up, limit = request + 16 | request in MiB, billed at max(request, use) | disk billed as memory at 20:1 | volumes, memory snapshots (beta) | seconds | $0.06–0.08 |
| **E2B** | 2–8 vCPU | 4–8 GiB class | per-sandbox disk | persistent sandbox, ≤24 h sessions | ~1 s | $0.08 |
| **Daytona** | per vCPU | per GiB | per GiB, persistent | volumes | ms–s | $0.10 |
| **Blacksmith / Depot / Namespace** | CI runners | CI runners | sticky disks at $0.50/GB-mo | CI-shaped | job start | $0.18 (Depot/GHA), $0.004/min Blacksmith |

Sources: `../references/cf-containers-pricing-2026-11-29.txt`,
`../references/fly-pricing-2026-11-29.txt`,
`../references/fly-machines-2026-11-29.txt`,
`../references/modal-volumes-2026-11-29.txt`,
`../references/depot-docs-2026-11-29.txt`,
`../references/modal-resources-2026-11-29.txt`,
`../references/modal-pricing-2026-11-29.txt`,
`../references/e2b-pricing-2026-11-29.txt`,
`../references/daytona-pricing-2026-11-29.txt`,
`../references/depot-pricing-2026-11-29.txt`,
`../references/blacksmith-pricing-2026-11-29.txt`,
`../references/buildbuddy-pricing-2026-11-29.txt`.

## Why not Modal

Nothing disqualifies it. It is the cheapest CPU per hour of the group, its
memory billing is honest (`max(request, usage)`), and it has both Sandboxes and
memory Snapshots. Two frictions, neither fatal:

- **No local disk worth the name.** Disk is billed through the memory request at
  20:1, and the durable store is a network Volume. A Rust target dir on a
  network volume is the thing `03-cache-and-disk.md` warns about.
- **The agent loop is still yours.** Modal gives you a container and a Python
  SDK; it does not give you custody, a fence, a gate, or a session.

So Modal is a legitimate worker substrate — arguably the best price — if the
target dir lives in the container's ephemeral disk and the workspace is restored
from a volume archive at start. That is the same shape as Cloudflare, with a
cheaper core and a less convenient disk.

## Why not E2B

E2B is the closest product to this problem (a sandbox per agent, sessions up to
24 hours, persistent sandbox). With Tauri out of the development loop
(`11-scope.md`) its 2–8 vCPU / 4–8 GiB envelope fits a web-only Rust core, so the
blocker moved from memory to price and shape: Hobby is free credits with a 1-hour
session cap and 10 concurrent sandboxes; Pro is $150/month. For 40-minute tasks
the cap is just enough and the retry case is not — a trial, not a base.

## The one that fits the session best: Fly

Fly Machines have the shape a session wants and that the other platforms do not:

- **a volume survives the machine** ($0.15/GB-month), so `/srv` — bare clone,
  target dirs, sccache dir — outlives every session;
- **a stopped machine costs $0.15/GB-month of rootfs**, not the monthly price;
- machines start in seconds via an API, so a session can create its own fleet;
- billing is by the second.

For a 20-session month, 20 machine-hours a session at ~$0.09/h is ~$36, plus a
40 GB volume at ~$6. That is 4–5x an hourly box and about the same as a flat
monthly one, with no ordering latency and no disk to lose. The catch is that the volume is network storage: the target dir on it
will be slower than NVMe, so the design should copy the workspace to local disk
at start and sync back at the end — which is exactly the snapshot/restore dance,
just with a commodity primitive.

## The remote-execution question, answered

Could BuildBuddy/EngFlow/Buildbarn replace the fleet? Only if the build system
speaks REAPI. Cargo does not. The Rust equivalents are:

- **`sccache`** — caches compilations; works today, backed by R2. This is the
  cheap 80% of remote execution, and it is already in the plan.
- **`sccache-dist`** — real distributed compilation, needs a scheduler and build
  servers with matching toolchains. Worth it on a second machine, unnecessary
  on one.
- **Bazel / Buck2** — speak REAPI and would make BuildBuddy/EngFlow work. That is
  a change to the product's build system, not to its hosting, and nothing in this
  research justifies it.

Blacksmith, Depot and Namespace are the "BYO runner" middle: they run your CI
job in their container, cheaper or faster than GitHub's. They are a good answer
to "the gate needs a clean machine" and a bad answer to "the agent needs a
workspace for 40 minutes", because they are priced and shaped per job.

## Where this leaves the choice

| if the constraint is… | choose |
|---|---|
| no machine at all, smallest ops surface, 20 GB is enough | **Cloudflare** |
| a parkable workspace and a per-second bill, cheapest | **Fly Machines + volume** |
| cheapest CPU, bursty, disk can be ephemeral | **Modal** |
| the build fits in 8 GiB and you want agent ergonomics | **E2B** |
| a flat bill and no surprises | the monthly box (`02-hosting.md`) |
| the gate only | Depot/Blacksmith/Namespace, if the gate is the only CI |
