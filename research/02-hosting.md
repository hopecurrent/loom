# Hosting: where the workers run

Status: 2026-11-29. Prices are from the snapshots in `../references/`, all
**excl. VAT**, and convert at ~1.08 USD/EUR where a dollar figure is given.
VAT is not a cost for a business that reclaims it; it is a cash-flow detail.
Check the snapshot date before quoting any of this.

`REPORT.md` §7 guessed €40–80/month for a box; this is the same order of
magnitude with dated prices, the core-hour arithmetic shown, and the per-minute
alternatives priced the same way.

## So what

At the load this fleet exists for — the heavy tier, which is what verification
above the language level implies — **one fixed box beats every per-minute
provider by 3–20x**, and the reason is structural, not a discount: the agent is
latency-bound, so most of a task's wall clock is a machine sitting idle while a
model thinks. A fixed box bills that idle at zero. A per-minute provider bills
it at the peak rate, and then bills disk and cache on top.

At the lean tier the two are roughly a wash, which is worth knowing: if the
heavy checks stay out of the bar, hosted CI is competitive and the box is a
convenience, not a saving.

The second finding is that **the bar matters more than the box**. Moving
mutation testing off the per-candidate path cuts per-tree verification load
~8x. No hosting choice comes close to that.

## The candidates

### Fixed, monthly

| option | cores | RAM | disk | €/month | €/1k core-h | notes |
|---|---|---|---|---|---|---|
| netcup RS 1000 | 4 dedicated | 8 GB | 128 GB NVMe | 21.73 | 7.44 | 12-month term |
| **netcup RS 2000** | **8 dedicated** | **16 GB** | **256 GB NVMe** | **40.70** | **6.97** | 12-month term |
| netcup RS 4000 | 12 dedicated | 32 GB | 512 GB NVMe | 77.83 | 8.88 | 12-month term |
| **Hetzner AX41** | **6c/12t** | **64 GB** | **2× 512 GB NVMe** | **59.00** | **13.47** | monthly, €0.0945/h, no setup |
| Hetzner AX42 | 8c/16t | 64 GB DDR5 | 2× 512 GB NVMe | 99.00 | 16.95 | + €49 setup |
| Hetzner AX102 | 16c | 128 GB | 2× 1.92 TB | 259.00 | 22.18 | out of budget |
| Hetzner auction | 8–12c class | 64 GB | 2× SSD | ~30–45 | ~6–8 | **unverified**: the page is JS-only; stock varies |
| OVH Advance | 6–24c | 32 GB–1 TB | 2–8 disks | from 136 | — | out of budget |

Sources: `../references/netcup-root-2026-11-29.txt`,
`../references/hetzner-ax-2026-11-29.txt`,
`../references/hetzner-auction-2026-11-29.txt`,
`../references/hetzner-cloud-2026-11-29.txt`,
`../references/ovh-baremetal-2026-11-29.txt`.

Two things to notice in that table:

- **core-hours per euro are best at netcup** (dedicated EPYC vCores, ~€0.007),
  but RAM is thin: 16 GB on the RS 2000 is 2–3 concurrent Rust builds, not 6.
- **Hetzner AX41 is the RAM-per-euro pick**: 64 GB for €59, month-to-month,
  hourly billing, no setup fee. That headroom is what lets a heavy link and a
  cold target dir coexist without the OOM killer deciding throughput.

Hetzner Cloud is not in the table because the shared plans are burst-credit
VPSs and the dedicated-vCPU plans start at €36.99 for a shape the landing page
does not name; the price calculator, not the landing page, is what would settle
it.

Dedicated prices are "from" prices: more RAM or bigger disks cost more, and the
AX42's €49 setup fee is not in its monthly figure.

### Per-minute and per-sandbox

| provider | unit price | ≈ per vCPU-hour | included |
|---|---|---|---|
| GitHub Actions, 2-core Linux | $0.006/min | $0.18 | $12–18/mo of compute by plan |
| GitHub Actions, 1-core Linux | $0.002/min | $0.12 | same pool |
| GitHub Actions, macOS | $0.062/min | — | not a fleet option |
| Depot | $0.00005/s/vCPU | $0.18 | $20/mo: 2,000 sandbox min + 2,000 GHA min |
| Namespace | $100/mo for 100k unit-min | $0.06 | 1 unit-min = 1 vCPU + 2 GB |
| E2B | $0.000014/vCPU/s + $0.0000045/GiB/s | $0.05 + RAM | Pro $150/mo |
| Modal | $0.0000131/core/s + $0.00000222/GiB/s | $0.047 + RAM | $30/mo free credit |

Sources: `../references/gha-billing-2026-11-29.txt`,
`../references/depot-pricing-2026-11-29.txt`,
`../references/namespace-pricing-2026-11-29.txt`,
`../references/e2b-pricing-2026-11-29.txt`,
`../references/modal-pricing-2026-11-29.txt`.

Per core-hour, Namespace, E2B and Modal look *cheap* next to GHA and Depot.
They are not, once RAM and the idle problem are priced in:

- Namespace's unit is 1 vCPU **and 2 GB**. A Rust build at 8 GB per core is
  4x the unit; the real rate is ~$0.24/core-h, not $0.06.
- E2B 8 vCPU + 16 GiB = $0.0504×8 + $0.0162×16 = **$0.66/hour** (the cores
  alone are $0.40).
- Modal 8 cores + 16 GiB = $0.0472×8 + $0.0080×16 = **$0.51/hour** (the cores
  alone are $0.38).
- All of them bill the **model's thinking time**, which is most of the task.

## A day, priced

Heavy tier: 66 CPU-hours (100 trees × 40 min × 8 cores), i.e. 8 cores busy for
8.25 hours. Lean tier: 8 CPU-hours. For a fixed box the daily figure is simply
`monthly / 30` — the box costs the same whether the day is busy or idle, which
is the point. For a per-minute provider it is the usage.

| option | heavy day | heavy month | lean month | peak headroom |
|---|---|---|---|---|
| netcup RS 2000 | €1.36 | **€40.70** | €40.70 | 8 cores max |
| Hetzner AX41 | €1.97 | **€59.00** | €59.00 | 6 cores max, 64 GB |
| GHA 2-core runners | $11.88 | **$356** | $43 | elastic |
| Depot | $11.88 + $20 | **$376** | $63 | elastic |
| Namespace $100 plan | ~$5.8 | **~$175** | $100 | elastic, 2 GB/core |
| E2B | $5.47 | **$164** | $20 | elastic, session ≤24 h |
| Modal | $4.17 | **$125** | $15 | elastic |
| laptop | 0 | **~$0** | $0 | one slot, and it is your laptop |

The elastic column is honest: at a *lean* bar and a *low* task rate, serverless
is in the same range as a box, and it has no ops. The box wins when the queue
is deep, and it wins on the two things a queue needs: a warm cache on local
NVMe, and a disk that holds four target directories without a storage line
item.

## Two arithmetic facts worth keeping

**The gate is a job.** At 100 trees/day, even if only half reach the gate,
~10 minutes per merged-tree run is ~8 hours of machine time per day. At 20
trees/day it is 3 hours, which shares a slot.

**Idle is the product.** A fixed box at full utilisation costs ~€0.007–0.013
per core-hour. A per-minute provider costs $0.05–0.18 per core-hour *and*
charges for the 20 minutes the agent spent waiting on a token. That gap is not
a procurement detail; it is the reason the fleet is a box.

## Hourly, precisely

"Rented by the hour" means three different things, and only one of them can be
started on demand and parked afterwards.

| product | hourly? | can you stop paying? | disk survives? | starts in |
|---|---|---|---|---|
| **Hetzner dedicated** (AX41 €0.0945/h) | yes, capped at the monthly price | only by **cancelling**, which deprovisions the disk | **no** | minutes to hours, stock-dependent; ordering is not in the API |
| **Hetzner Cloud** (shared from €5.49, dedicated vCPU from €36.99/mo) | yes, capped at the monthly price | delete the server; **powering it off still bills** | with a **snapshot** (billed per GB-month) or a **volume** (hourly, monthly cap, attached to one server) | ~1 minute, API |
| **Cloudflare** (`08-cloudflare.md`) | per 10 seconds | sleep; disk is ephemeral unless snapshotted | snapshot (20 GB, beta) or R2 | 1–3 s |

Sources: `../references/hetzner-ax-2026-11-29.txt`,
`../references/hetzner-billing-2026-11-29.txt`,
`../references/hetzner-volumes-2026-11-29.txt`,
`../references/hetzner-block-storage-2026-11-29.txt`,
`../references/cf-containers-faq-2026-11-29.txt`.

Two details that decide the session workflow:

- **A dedicated server cannot be paused.** Stopping the bill means cancelling
  it, and the disk goes with it. Re-ordering is neither instant nor guaranteed,
  and the AX42/AX102 setup fees (€49/€129) are per order. So "hourly AX41" is
  cheap *if you keep it for the month* and awkward if you create it per
  session.
- **A cloud server can.** Delete it, keep a snapshot of the disk (or a volume
  holding `/srv`), recreate it in about a minute, and restore in a few. That is
  the only Hetzner shape that is both on demand and stateful, and it costs more
  per core than a dedicated box.

For the session pattern in `09-sessions.md` (~100 machine-hours a month), the
three honest shapes are:

| shape | per session (5 h) | per month, 20 sessions | catch |
|---|---|---|---|
| AX41, monthly | €1.97 | **€59** | idle 90% of the month, but always ready |
| AX41, re-ordered per session | €0.47 | ~€9.45 | ordering latency, cold disk, new IP; no snapshot |
| cloud server + snapshot/volume | ~€0.5–1.5 | ~€10–30 | higher €/core; snapshot restore time |
| Cloudflare sandboxes | ~$2 | ~$30–60 | 20 GB disk; beta snapshots |

The middle two are why "hourly fits better" is right in spirit and needs care in
practice: the cheap hourly product is the one that cannot be parked, and the
parkable one costs more per core. Budget €10–30 for the hourly shapes, €59–68
for the always-ready one, and let the choice be about whether a session can wait
for provisioning.

## Shape, not just size

The recommendation is not "rent the cheapest thing". It is:

- **one box, containers, one worker per container**, as `deploy/` already
  assumes;
- **month-to-month where possible** (AX41) so a wrong size is a week, not a
  year (netcup's €40.70 is a 12-month price);
- **hourly burst on the same provider** (Hetzner bills dedicated by the hour:
  a burst day is ~€0.95, a full burst month ~€68) rather than a second vendor,
  so the image, the cache and the provisioning script are reused;
- **no Kubernetes, no autoscaler, no Apple in the fleet.** Kubernetes was
  rejected in decision 0001; an autoscaler is the same argument with a smaller
  bill. One box, ten workers, one owner.

## What would change this

- The queue is smaller than believed (< 10 trees/day, mostly one at a time):
  then the laptop plus a cache bucket is the honest answer and the box is
  premature.
- The repository turns out to need 40 GB of disk per tree: then a 1 TB box is
  mandatory and netcup's 256 GB is disqualified.
- The work becomes mostly macOS-specific: the Linux fleet stops being the
  answer for it (decision 0002).
- A second person joins. Then "one owner, one box" is still true; the thing
  that changes is that the box needs a second provider for failover, not a
  second architecture.
