# The work, and what it costs a machine

Status: 2026-11-29. Answers one question: **given the work this fleet exists to
do, what does one tree cost, and what does a day of trees cost?**

Everything here is a model with its assumptions written down. The repo's own
`bench/measure.py` is what turns it into a measurement; until that has run on
the real repository, treat the numbers as a budget, not a fact.

## The tasks

A worker gets a mid-level instruction on an existing Rust/Tauri repository:

- a refactor that keeps behaviour and moves structure,
- a small feature that **expands the surface area** — a new command, a new
  field, a new state, a new public function,
- and the tests that make the change believable, including verification the
  language does not give you (properties, models, proofs, mutations).

Four consequences shape the machine:

1. **The agent is latency-bound, not CPU-bound.** Most wall-clock time is the
   model thinking. The box is idle while that happens, which is why a worker
   costs a *slot*, not a core.
2. **Compile and test dominate machine use.** For every task, `cargo build` +
   the suite is larger than everything the agent does locally. The existing
   `REPORT.md` already says this; nothing in the research contradicts it.
3. **Surface expansion needs surface checks.** "It compiles and the tests pass"
   does not notice a widened public API. The bar needs a diff of the public
   surface and a semver check, or agents will grow the API by accident.
4. **Verification above the language level is expensive and lumpy.** Property
   tests are seconds; a model check, a Kani proof, Miri, or a mutation run is
   minutes to an hour. If all of it sits on the per-candidate path, the box is
   sized by the slowest tool, not by the work. See `06-verification.md`.

## The cost of one tree

From `bench/README.md` and `REPORT.md`, which are the repo's own numbers:

| phase | what it is | order of magnitude |
|---|---|---|
| agent turns | model latency, tools; little local CPU | 10–40 min wall clock |
| first build, cold target dir | once per fresh worktree | 5–15 min on 6–8 cores |
| incremental rebuild after an edit | the agent's real inner loop, ×20–40 | 10–60 s each |
| suite (nextest, workspace) | no early exit | 1–5 min |
| in-diff property/model/proof checks | bounded, per candidate | 1–10 min |
| mutation testing in diff | per candidate | 20–40 min (the outlier) |

Two per-tree totals are worth carrying:

| tier | what is in it | per tree | CPU-hours per 100 trees/day |
|---|---|---|---|
| **lean** | build + suite + fast property checks | ~5 min wall clock, ~1 core busy | **~8 CPU-h** |
| **heavy** | the same **plus** mutants | ~40 min wall clock, ~1 core busy | **~66 CPU-h** |

A worker *holds* 2–4 cores while it runs; the CPU-hour figure is the work, not
the reservation. That distinction matters the moment a provider bills reserved
memory and idle time instead of work — see `08-cloudflare.md`.

The repo already draws the conclusion: mutation testing leaves the per-tree
path. It is ~90% of the machine cost and it is the workload that shards
perfectly, so it belongs on a nightly or on-demand run, not in the gate.

## Arrival rate, and why burstiness matters more than average

The stated arrival rate is 15–30 trees per hour or two, so **100–200 trees a
day** when the queue is unthrottled — in bursts of 5–10 concurrent, then days
of nothing.

Little's law, as `bench/README.md` applies it:

```
slots = (seconds per tree × trees per hour) / 3600
```

- lean, 13 trees/h: ~1.1 slots
- heavy, 13 trees/h: ~8.7 slots

A burst of 10 concurrent workers for one 8-hour day on 8 cores is ~10 hours of
full machine time. **A fixed box pays for that day once. A per-minute provider
charges for it at the peak rate.** That is the whole hosting argument, and the
numbers are in `02-hosting.md`.

## The shape that actually matters: a session

The arrival-rate framing above is what the repository assumed; the real shape is
narrower and sharper (`09-sessions.md`):

```
design 1–2 h → 10–30 tasks run unattended for 2–4 h → review by voice
```

Three consequences for sizing, none of which is "average trees per day":

- **Five slots is the floor, not the peak.** 30 tasks in a 4-hour window at 40
  minutes each is 20 task-hours.
- **The machine is idle ~90% of the month** (20 sessions × 5 hours out of 730),
  so a flat monthly rental is mostly paying for an empty desk.
- **The gate, not the workers, decides whether the batch finishes.** Serial
  landing of 30 candidates is ~6 hours; the batch has to integrate as a set
  (`09-sessions.md`).

A day of 100 trees is still the useful upper bound for capacity, but the
decisions in this folder should be read against the session, not the day.

## Resource per tree

| resource | rule of thumb | why |
|---|---|---|
| cores | 2 per worker with a lean bar, 4–6 with a heavy one | linking is parallel, tests are parallel |
| memory | 8–16 GB per concurrent build | a Rust link plus rustc workers holds a lot of RSS |
| disk | 5–20 GB per live target dir, plus the object store | disk bites before cores; this is the real ceiling |
| cache | one content-addressed bucket, shared | cold cache is the difference between 5 and 15 minutes |

## What this means for a budget

- The **machine** is cheap: 8 cores and 16 GB is a €40/month class of box, 6
  cores and 64 GB is €59. Both are inside a $100 budget with room to spare.
- The **bar** is the cost driver. Moving mutants from per-tree to nightly is
  an 8x reduction in per-tree verification load at the same throughput — bigger
  than any choice of provider.
- The **model** is the cost driver at a different scale. Even at $0.50–$2 a
  task, 100 tasks a day is $1,500–$6,000 a month. Infra under $50 is real; a
  *total* under $50 is not, unless the task rate or the model tier changes.
  See `05-model-cost.md`.

## Open, until measured

- the real per-tree time on the real repository (roadmap 0.0.2a), and the real
  number of tasks in a session (10? 30?), which sets the slot count,
- the real target-directory size, which decides how many trees one disk holds,
- the real cache hit rate across the box and the laptop,
- how often the queue is actually 10-wide rather than 3-wide. A fleet sized for
  the peak that runs at the mean is a fleet you overbought.
