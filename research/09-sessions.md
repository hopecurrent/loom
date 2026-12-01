# The session, and its arithmetic

Status: 2026-11-29. Answers: **what has to happen in the 2–4 hours after the
design hour, and what does it cost in slots, minutes and trees?**

This note replaces the "100–200 trees a day" assumption used everywhere else.
It also retires the laptop: it is the current bottleneck, so it is not the
measurement rig and not the fallback.

## The shape

```
design 1–2 h        →  10–30 task specs, each with the verification it must write
run 2–4 h, away     →  build, test, verify, integrate; nobody at the desk
review by voice     →  what landed, what failed, what needs a decision
days off            →  the machine should cost nothing
```

## What a slot is

A **slot** is one job admitted at a time by one worker:

- one container, with its own worktree, its own target dir, and a fixed CPU/RAM
  reservation (2–4 cores, 6–8 GiB for the Linux/web target);
- holding that reservation for the whole task, including the agent's thinking
  time, even though the CPU is idle then;
- counted as capacity, not as a process. Five slots is five concurrent jobs,
  whether that is five containers or one box with five workers.

A slot is not a core and not a worker. A worker is the process that holds a
slot; a core is what a slot uses while it builds.

## Slots, from the deadline backwards

| tasks/session | 30–40 min each | slots for a 4 h window | wall clock at 5 slots |
|---|---|---|---|
| 10 | 5–7 task-hours | 2 | ~1 h |
| 20 | 10–13 | 4 | ~2.5 h |
| 25 | 13–17 | 5 | ~3.3 h |
| 30 | 17–20 | 5 | ~4.0 h (no slack — take 6) |

**Five is the floor; six is the safe number.** That is the whole sizing
argument, and it is about the deadline, not throughput.

## The trees, counted

A tree is one build + test of one candidate: one task, plus retries (~20%).

| sessions/month | candidates/session | trees/month |
|---|---|---|
| 8 (2/week) | 25 | 240 |
| 16 (4/week) | 25 | 480 |
| 30 (daily-ish) | 25 | 900 |

Machine cost per tree, at 16 sessions/month (480 trees):

| shape | €/month | $/tree, machine only |
|---|---|---|
| AX41 monthly, €59 | 59 | **$0.13** |
| AX41 hourly, 80 h | ~5 | **$0.01** |
| Fly machines + 40 GB volume | ~10–15 | **$0.03** |
| Cloudflare, 5 slots | ~35–40 | **$0.09** |
| laptop | 0 | — (and it cannot do it) |

Against that, one tree costs **$0.10–$1.20 in tokens** (`05-model-cost.md`). So
the machine is 2–10% of the cost of a tree, and the only reason to optimise it
is that it is the part you can cap.

## Arrivals are not a batch

Thirty candidates do not appear at once. They are enqueued over the design hour
and finish over the next two, so the gate is a **queue**, not a barrier:

- arrivals: 25 candidates over 4 hours ⇒ λ ≈ 6.25/hour
- gate service: one merged-tree run ⇒ 12 minutes ⇒ μ = 5/hour
- utilisation ρ = λ/μ ≈ **1.25** — unstable; the last candidate lands hours late

Three ways out, and only one is cheap:

| change | μ | ρ | note |
|---|---|---|---|
| shorten the bar to 5 min | 12/h | 0.52 | **the answer**: affected-only tests, warm cache |
| batch 4 arrivals per run | 16/h | 0.39 | needs a bisect on failure |
| two speculative lanes | 10/h | 0.63 | needs spare slots; the roadmap's answer |

So the merge queue is stable **if and only if** the per-candidate bar is about
five minutes. That is a stronger requirement than "fast enough", and it comes
from the queue, not from the workers.

## Testing less, on purpose

The way to a five-minute bar is not a faster machine; it is not running the
whole suite:

- **affected only**: `cargo nextest run -p <changed crates> -p <dependents>`,
  derived from `cargo metadata` and the diff;
- **changed lines only**: `cargo llvm-cov` per task, with a floor on added lines
  rather than on the repository;
- **mutants in diff**: `cargo-mutants --in-diff`, already bounded by the change;
- **a full run at the end**: the merged-tree gate still runs the whole suite
  once per landing, which is what catches the interaction the affected set
  misses.

That last line is the safety argument. Selection makes the *per-candidate* bar
cheap; the *merged tree* run stays complete, so the thing that lands is still
tested as a whole. If the full suite is 3 minutes and the affected set is 40
seconds, the gate's service rate goes from 5/h to 12/h and the queue stabilises.

## Stages: editor, build, test

Three containers instead of one is a **billing** optimisation, not a throughput
one:

| model | per task | why |
|---|---|---|
| one 4 vCPU / 12 GiB container for 40 min | $0.17 | memory is paid for while the agent thinks |
| editor (0.25 vCPU / 1 GiB, 25 min) + build (4 vCPU / 12 GiB, 15 min) | $0.13 | **~25% cheaper** when memory is billed per second |
| the same on a rented box | no change | memory is free between jobs; only complexity is added |

What stages buy regardless of price:

- **the model key never enters the build container** — the editor holds it, the
  build container gets no network;
- **test shards** are just more containers with the same image, which is the
  cheap way to cut wall clock;
- **a smaller blast radius**: a build that runs untrusted code cannot touch the
  agent's credentials.

What they cost: the workspace has to move between them. On Fly that is a volume;
on Cloudflare a snapshot (beta, 20 GB); on a box a bind mount (free). If the move
is not cheap and fast, three containers are worse than one — and on a box they
are strictly worse.

**Verdict:** one container per slot on the box; editor + build split only when
the platform bills memory by the second. Test *shards* are worth it everywhere.

## Fitting in 20 GB

The 20 GB ceiling is a property of the Cloudflare instance, and it is close but
workable if the image is trimmed and debuginfo is off:

| item | size | how |
|---|---|---|
| image | **2.5–3.5 GB** | `rust:1.85-slim` + the bar's tools; node for the web build |
| repo | 1–2 GB | shallow clone, no LFS |
| target dir | **3–6 GB** | `CARGO_PROFILE_DEV_DEBUG=0`, `CARGO_INCREMENTAL=0` |
| sccache local | 0 | bucket-backed; a 1–2 GB local dir at most |
| **total** | **7–12 GB** | 8–13 GB of slack |

`CARGO_PROFILE_DEV_DEBUG=0` is the single biggest lever: debuginfo is often half
of a debug target dir, and an agent never reads it. With Tauri out of scope
(`11-scope.md`) the desktop link and its webkit dependencies are gone, which is
what turns this from "tight" into "comfortable".

## Being told, not asking

For an owner who is away and speaking, three things are missing from
`specs/05-protocol.md`:

- **a session** as a first-class object: the tasks, one definition of done, one
  state, one ETA, one result;
- **a push** on completion, on a failure that needs a decision, on a gate that
  could not land — one webhook is enough;
- **a sentence**: "22 of 25 landed; 3 failed (2 clippy, 1 test that cannot
  fail); 1 is waiting on a decision." Generated from the event log.

The MCP door is already the right shape for a voice assistant: read, enqueue,
cancel, requeue — and no tool that lands, because the gate lands.

## What this does not change

The fence, the bar, and the direction of flow (Thread Flow decides what; loom
decides where). What changes is the unit: the fleet is sized for **one session
inside one afternoon**, started from a sentence and finished without a person.
