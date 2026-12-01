# Five ways to host the fleet, priced

Status: 2026-11-29. A proposal for the owner, not a decision. Every figure comes
from the notes in this folder and the dated snapshots in `../references/`; every
idea names what it refuses and what would make it wrong.

## The constraint, restated honestly

Two budgets are in play and they behave differently:

- **The machine**: €40–60 a month, flat. It does not care how many tasks run.
- **The model**: $0.05–$2 per task. It scales with exactly what the fleet is
  for.

So "under $50" and "under $100" are achievable as an *infrastructure* budget
immediately. As a *total* budget they are a cap on `tasks/day × model tier`.
`05-model-cost.md` works the arithmetic; the short version:

| total/month | what it can be |
|---|---|
| $50 | the laptop + a cheap tier, ~16 tasks/day |
| $50 | one €40 box + a cheap tier, ~2 tasks/day |
| $100 | the laptop + a mid tier, ~9 tasks/day |
| $100 | one €59 box + a mid tier, ~3 tasks/day |

**The box rows are the finding, not a typo: at a fixed total budget the box
costs tasks.** What it buys is concurrency, survival, and a laptop that stays
usable — not throughput. See `05-model-cost.md` for the table and the
caveats.

If the queue really is 100–200 tasks a day, no hosting choice makes the total
$100. That is worth saying out loud before buying anything.

## The ideas

### A. The €40 box — netcup RS 2000

8 dedicated EPYC vCores, 16 GB RAM, 256 GB NVMe, 12-month term.

- **Cost:** €40.70 + ~€4 (cache + backup) ≈ **$48/month**
- **Runs:** 2–3 workers at 4–8 GB each; ~60 trees/day at a 30-minute task
  (capacity is not the constraint — the model bill is)
- **Good:** most core-hours per euro in the whole survey (€0.007/core-h); no
  setup fee; the number is under $50 with room for a cache bucket
- **Bad:** 16 GB is the ceiling on concurrency, and 256 GB holds barely three
  target dirs plus a cache. One heavy link at 10 GB and a fourth worker is an
  OOM or a full disk. A 12-month term; upgrades within a generation are
  possible, switching generation is not.
- **Refuses:** a fifth worker, a second repository, a comfortable nightly
  mutant run while four builds are live
- **Choose when:** the measured slot count is ≤ 3 and the target dir is ≤ 10 GB

### B. The €59 box — Hetzner AX41 (recommended)

6 cores / 12 threads, 64 GB DDR4, 2× 512 GB NVMe, 1 Gbit, month-to-month.

- **Cost:** €59 + ~€4 ≈ **$68/month**
- **Runs:** 4–5 workers; the nightly mutant run uses the whole box afterwards
- **Good:** 64 GB and 1 TB remove both ceilings at once; no setup fee; **hourly
  billing (€0.0945/h)**, so a burst day is ~€0.95 and there is no long
  commitment; the same provider, image and cache as the base
- **Bad:** fewer cores than netcup and an older CPU generation (Zen 2); the
  monthly price is over the $50 ideal, though under $100
- **Refuses:** elasticity, multi-tenancy, a second box
- **Choose when:** the queue is bursty at 5–10 wide and disk is the risk the
  repo already named (`design/architecture.md` §7). This is the shape the
  current `deploy/` and `REPORT.md` already assume.
- **Variant B′ — the auction box:** the same class from Hetzner's server
  auction at ~€35–45 (unverified: the page is JS-only and stock varies). Same
  money as A with B's RAM, if you can wait for stock and accept no SLA.
- **Variant B-hour — the same box, cancelled between sessions:** €0.0945/h, so
  ~€0.47 for a 5-hour session and ~€10/month at 20 sessions. The catch is that
  a dedicated server cannot be paused: cancelling deprovisions the disk, there
  is no snapshot, and re-ordering is not instant. Cheap only if you are willing
  to rebuild it (`../research/02-hosting.md`, "Hourly, precisely").
- **Variant B-cloud — a cloud server with a snapshot or volume:** the only
  Hetzner shape that is on demand *and* stateful. Delete it between sessions,
  recreate in ~1 minute, restore `/srv` from a snapshot or a volume. Costs more
  per core than a dedicated box; ~€10–30/month at 20 sessions.

### C. Base + burst — AX41, plus the same box by the hour

Keep B, and add a second AX41 (or AX42) only on days the queue is 10-wide.

- **Cost:** $68 baseline + €3–8 on a 3–8 day burst month ≈ **$71–79/month**
- **Runs:** 4–5 workers normally, 9–10 for a day when it matters
- **Good:** pays for peak only when peak happens; the same image, provisioning
  script and cache bucket; a burst that lasts the whole month costs about a
  second monthly box (€68 at €0.0945/h for 720 hours), so the choice is
  reversible month to month
- **Bad:** a cold cache and a cold clone on the burst box is most of a day's
  benefit; the broker is still single-instance, so this is more workers, not
  more availability; it needs `provision.sh` to be genuinely reproducible,
  which it is not yet proven to be
- **Refuses:** autoscaling; this is a human (or a cron) deciding, once
- **Choose when:** measurement shows ≥ 8 sustained slots on burst days and the
  queue misses deadlines

### D. No box — hosted runners and sandboxes

GitHub Actions or Depot for the gate, E2B or Modal for the agent shell, R2 for
the cache. A $5.49 VPS (or the laptop) holds the broker and its SQLite file.

- **Cost:** $20 (Depot) + $5.49 (broker) + ~$1 (cache) + usage. The usage is
  the whole story: **$45–60/month** with the lean bar (8 CPU-h/day), and
  **$330–380/month** with the heavy one (66 CPU-h/day) at 100 trees/day
- **Runs:** elastic, no ops, nothing to patch
- **Good:** zero machine ownership; the honest choice while the shim is still
  unproven; the gate gets a clean, disposable environment every time
- **Bad:** per-minute billing charges for the model's thinking time, which is
  most of a task; a 20 GB target dir and a warm cache are storage line items,
  not local paths; session limits (E2B 24 h on Pro) fight a long agent run; and
  the broker is still a pet, so "no box" is really "one small box and a
  provider"
- **Refuses:** the 3–20x cost advantage a fixed box has **at the heavy tier**,
  and offline resilience. At the lean tier it is roughly a wash
- **Choose when:** the fleet is a 2-week experiment, or the owner is not ready
  to own a Linux box. For the agent side of this shape see
  `07-products.md` — Copilot cloud agent, Cursor, Devin and OpenHands all
  sell the session; none sells the gate

### E. No new machine — the laptop, a cache bucket, and a queue

- **Cost:** ~**$1–4/month** (R2/B2 cache; Tailscale free)
- **Runs:** 1, occasionally 2 concurrent jobs; measures the real bottleneck
  without pretending the fleet exists
- **Good:** the arrival rate is what the repo's own numbers say it is (1.1
  slots lean, 8.7 heavy), so this may be enough; commits nothing
- **Bad:** no survival, no parallelism during a burst, and a laptop that
  compiles is a laptop that cannot be used
- **Choose when:** always, for the next two weeks. See below.

### F. Cloudflare sandboxes — no build server at all

A Worker starts a microVM per task, runs the agent and the build inside it,
keeps files in a snapshot or an R2 bucket, and stops billing when it sleeps.
The broker stays where it is: a €5–6/month VPS running the existing Rust `loom`.
That is **F2** in `08-cloudflare.md`; the all-Cloudflare version (**F1**) would
mean rewriting `loom-store` in TypeScript, and a **hybrid (F3)** keeps the
nightly mutation run on an hourly box.

- **Cost:** $5 Workers Paid + $5.49 broker VPS + ~$1 R2 + compute at
  $0.10–0.13 per core-hour. **~$60/month** at session volume (5 slots, 16
  sessions), **~$205** at 100 heavy trees/day, **$1,600+** if a tree is really
  5.3 core-h. A cheaper per-second substrate is Fly Machines (~$40); see
  `10-build-systems.md`.
- **Runs:** one microVM per task, ×N concurrent up to the account limit; the
  broker is unchanged and the fence still lives in `loom-core`
- **Good:** no machine to patch, fill or back up; scale to zero between bursts
  ($5 in a quiet week); the reaper becomes a DO alarm; the model key stays in
  the Worker and never enters the sandbox; per-sandbox egress allowlist;
  microVM isolation by default; R2 is the cache, on one bill
- **Bad:** **the bill is linear in core-hours while the box is flat**, and idle
  RAM is billed — an agent waiting 20 minutes on a model pays 20 minutes of
  12 GiB. Hard ceilings: 4 vCPU / 12 GiB / **20 GB disk** per instance, a 20 GB
  snapshot with a 30-day life in public beta, a 6-hour inactivity window, and a
  DO scheduling policy that is itself in public beta. A build that outgrows
  20 GB (one target dir plus a toolchain) disqualifies it for the heavy tier.
- **Refuses:** owning the fleet; a flat bill; a target dir that does not fit in
  20 GB; running the broker as Rust on the platform
- **Choose when:** a build server is the thing you do not want to own, the
  measured core-hours stay under ~20/day, and `bench/measure.py` says one tree
  is under a gigabyte-hour of target dir

**D vs F, in one line:** D rents a CI product by the minute and still keeps a
broker; F rents a microVM by the second and keeps *your* broker. F is the better
version of "no box" because it does not ask you to move the gate into someone
else's YAML.

## Side by side

| | A netcup RS 2000 | B Hetzner AX41 | C base + burst | D hosted | E laptop | F Cloudflare |
|---|---|---|---|---|---|---|
| $/month, infra | **48** | **68** | 71–79 | 45–380 | **1–4** | 17–205 |
| cores / RAM / disk | 8 / 16 / 256 | 6 (12t) / 64 / 1024 | 12 / 128 / 2048 (two) | elastic | your laptop | 4 / 12 / 20 per VM |
| workers | 2–3 | 4–5 | 9–10 on burst | elastic | 1 | elastic |
| warm cache | local | local | local + cold burst | bucket only | local | snapshot / R2 |
| failure of the box | queue down until restore | same | same | provider-shaped | you are the box | microVM dies, job requeued |
| ops, hours/month | 1 | 1 | 3–5 | <1 | 0 | 1 |
| term | 12 months | monthly | monthly | monthly | none | monthly |
| biggest risk | RAM/disk ceiling | cost is 1.4x the $50 ideal | not reproducible yet | per-minute cost at peak | no parallelism | 20 GB disk; beta snapshots |

## Recommendation

**Buy nothing this week. Measure for two weeks on E, then choose by how the
session behaves, not by the month.**

The order is the roadmap's, and it is now shaped by `09-sessions.md`:

1. **Now — E.** Run `bench/measure.py` on the real repository from the laptop
   with an R2 cache. Three numbers decide everything: seconds per tree, the
   target dir's size, and the tasks-per-session you actually write.
2. **First, build the session path, not the fleet.** One command that starts a
   machine, provisions it, enqueues a batch, and one that pushes "batch done,
   here is the sentence". Without those, any machine above is a terminal you
   have to sit at, which is the thing this owner cannot do.
3. **Then — B-cloud (on demand, stateful) or B-hour (cheapest, rebuild each
   session)** if the measured session fits in 4–5 hours with 4–5 workers. If
   ordering reliability or setup time is a problem, take **B monthly**: €59 is
   the price of never thinking about provisioning again, and it is still under
   $100.
4. **If a build server is the thing you do not want to own — F.** €17–45/month
   at session volume, no machine, and the Rust broker survives. The 20 GB disk
   is the thing to test first.
5. **If the session is small (≤ 2 slots)**, stay on E. The laptop is not a
   fleet, but it is the right answer for a queue that is one deep.

### What makes it real

Three things that matter more than the hosting choice, and cost nothing:

- **Batch integration with bisection** (`09-sessions.md`). Thirty serial
  landings are six hours; a merged-tree run plus a bisect is about one. Without
  it, no machine makes the 2–4 hour window.
- **Move the long checks to after the batch** (mutation, Miri, fuzz), and keep
  the per-candidate bar under ~10 minutes. It is an ~8x cut in per-tree load,
  and the owner is asleep by then anyway.
- **Cap each worker's API key** (`04-isolation.md`). A runaway loop can outspend
  the machine in an hour; a cap turns it into a failed job that shows up in the
  batch summary.

### What makes it real

Two things the survey says are worth more than the hosting decision, and cost
nothing:

- **Move mutation testing and the long checks to a nightly run**
  (`06-verification.md`). It is an ~8x cut in per-tree verification load
  at unchanged throughput, and it is free of model cost — the workload that
  makes the 8 cores worth renting.
- **Cap each worker's API key** (`04-isolation.md`). One runaway loop can
  outspend the box in an hour; a spend cap turns that into a failed job.

### What would reverse this

- Target dir per tree > 20 GB, or the real per-tree time > 20 minutes: B
  becomes a 1 TB minimum, A is disqualified, and F's 20 GB disk is out.
- A session turns out to be 30 tasks in 2 hours: five slots is not enough and
  the machine has to be wider, not cheaper.
- Sustained ≤ 2 slots: B is overbought; E or A.
- Sustained ≥ 8 slots every day: C, or a second box, and then the broker needs
  the `SKIP LOCKED` selection that `specs/02-leases.md` reserves for that day.
- The work becomes Apple-specific: decision 0002 says the fleet stops being the
  answer, and none of these ideas changes that.

### Not on the table

Kubernetes, an autoscaler, a second provider for failover before there is a
second user, or Apple hardware in the fleet. Each was considered elsewhere
(`plan/goal.md`) and the argument has not changed: one box, ten workers, one
owner.
