# The cache and the disk

Status: 2026-11-29. Answers: **what does a warm build cost to keep, and where
does it live?** Disk, not cores, is the capacity limit this repo already names
as its main risk (`design/architecture.md` §7, `deploy/README.md`).

## So what

A compile cache is worth ~10 minutes per tree and costs under €2 a month. It is
the cheapest thing in this document. The disk to hold four target directories
is worth more thought than the cache is.

Three rules, all already in `specs/03-isolation.md`:

- one target directory per concurrent job, never shared;
- one content-addressed cache, safe for concurrent readers and writers;
- a cache failure degrades to a miss, never to a failed build.

## What sccache actually caches

`sccache` wraps the compiler and stores the *object file* for a compilation
unit, keyed by a hash of source, flags, compiler and environment. Two facts
that change how you size things:

- **It caches compilations, not links.** The final link is the part a Rust
  workspace spends most of its wall clock on, and it is not in the cache. A
  faster linker (`lld`, `mold`) buys more per build than a bigger cache does,
  and costs nothing.
- **Local disk is the fast tier.** `sccache` uses a local directory unless told
  otherwise and can be configured as multi-level (local first, bucket second,
  with backfill). A bucket is what makes the *laptop* and the *box* share
  work; it is not what makes one worker fast.

Sources: https://raw.githubusercontent.com/mozilla/sccache/main/README.md,
https://raw.githubusercontent.com/mozilla/sccache/main/docs/Distributed.md.

## What the shared bucket costs

| item | R2 | B2 |
|---|---|---|
| storage | 10 GB free, then $0.015/GB-month | 10 GB free, then $6.95/TB-month |
| reads | $0.36 per million (Class B) | free (Class B/C are free on pay-as-you-go) |
| writes | $4.50 per million (Class A) | free |
| egress | free | free up to 3x stored |

Sources: https://developers.cloudflare.com/r2/pricing/,
https://www.backblaze.com/cloud-storage/pricing.

A working estimate for this fleet:

- 50 GB of cache → **$0.60/month** on R2, **$0.35** on B2;
- 100 builds/day × ~2,000 cache reads → 6 M reads/month → **$2.16** on R2, $0
  on B2;
- writes: 100 builds/day × ~500 new units → 1.5 M/month → **$6.75** on R2.

So: **R2 is free at the 10 GB tier and ~$9/month at 50 GB with a heavy write
rate; B2 is ~$0.35.** Both are inside any budget here. Choose R2 if the
Cloudflare account already exists (one bill, free egress to Workers), B2 if the
write rate is high and egress is not a concern. Neither is a decision worth a
long document.

## Disk, which is the real constraint

| thing | size | notes |
|---|---|---|
| bare clone | 1–3 GB | one per repository, shared read-only |
| worktree | ~1× the source tree | cheap; the target dir is the cost |
| target dir | **5–20 GB** | debug build of a mid-sized Rust+Tauri workspace |
| sccache local dir | cap it, 10–40 GB | `SCCACHE_CACHE_SIZE`, LRU eviction |
| toolchain | 2–3 GB | rustup + the linkers |
| OS + Docker images | 10–20 GB | worker image, layers |

`4 × 15 GB` of target dirs plus 40 GB of cache plus the rest is ~120 GB. That
fits a 256 GB disk with no room for a fifth worker or a second repository; it
fits 2×512 GB comfortably.

Two consequences:

- **Sizing by core count is wrong.** `REPORT.md` §6 says disk and memory bite
  first, and the price table in `02-hosting.md` shows the trade: netcup gives 8
  cores for €40.70 but only 256 GB, Hetzner gives 6 cores for €59 with 1 TB.
- **Reclaiming has to be automatic.** A worktree removed without its target dir
  leaves 5–20 GB behind, and a reaped job is exactly the case where nobody is
  watching. `ISO-cleanup` already requires it; the deploy layer needs a timer
  as a second net, because the shim is the thing that might have died.

## Cheaper than a cache: build less

Ranked by effect per euro, before buying any storage:

1. **`lld` or `mold` as the linker.** Free, and often the largest single win on
   a Rust workspace link.
2. **One target dir per worker, reused across jobs.** A cold target dir is the
   15-minute case; a warm one is the 5-minute case. `ISO-target` allows this
   because a worker runs one job at a time.
3. **`cargo nextest`** instead of `cargo test`: faster runner, per-test
   timeouts, and shardable across cores for the nightly work.
4. **Incremental off in CI-shaped builds** (`CARGO_INCREMENTAL=0`): the
   incremental state is not shareable, bloats the target dir, and makes cold
   builds slower.
5. **The shared bucket**, for the laptop↔box direction only.

## What to measure before trusting any of it

`bench/measure.py` already reports the two numbers that matter: `build.noop`
(should be near zero with a warm cache) and `build.edit` (the agent's inner
loop). If `build.noop` is not near zero, the cache is being invalidated by
something in the environment — a path, a timestamp, an unpinned compiler — and
that is a correctness bug in the harness, not a reason to buy a bigger box.
