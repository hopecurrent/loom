# Bench: what one tree costs here

Two scripts, and one decision they exist to make: **is this a fleet problem, or
a sharding problem on one machine?**

```sh
bench/measure.py --repo ~/app --head job/a-branch --per-hour 13
bench/mutants.py --repo ~/app --in-diff main --shards 8
```

Neither touches the repository. Both work in a temporary worktree and remove
it afterwards (`--keep` to look inside).

## `measure.py`

Times the phases a worker actually runs, in order, against one tree:

| phase | what it tells you |
|---|---|
| `build` | the first build with this target dir: the cost an agent pays once |
| `build.noop` | a cache hit; should be near zero |
| `build.edit` | **the agent's real iteration**: one file touched, rebuild |
| `test` | the suite, no early exit |
| `mutants` | mutation testing in diff, if `--mutants` |

Then it applies Little's law to your arrival rate:

```
concurrency needed = (seconds per tree × trees per hour) / 3600
```

That number is the whole answer. If it is 1 or 2, you do not need a fleet.

## `mutants.py`

`cargo mutants` sharded across every core, each shard in its own worktree with
its own target directory and output folder, all sharing one `sccache`.

This is the workload that scales linearly with workers: no model, no network,
perfectly divisible. It is also the workload that does not belong in the
per-tree path: a tree that takes 40 minutes to mutate blocks
its own queue.

## The arithmetic, for 15–30 trees per hour or two

Midpoint ~13 trees/hour, ~100 per 8-hour day.

| per tree | CPU-hours/day | slots needed | on one 10-core machine |
|---|---|---|---|
| ~5 min (build + in-diff tests, warm cache) | 8 | ~2 | 10% utilisation |
| ~40 min (the same plus mutants) | 66 | ~9 | ~100% utilisation, no headroom |

The second row is why mutation testing leaves the per-tree path. The first row
is why the box does not need to be large.

## Reading it

- `build.edit` small, `build` large → the cache is cold when it matters. Warm it
  from the fleet *and* the laptop, one bucket.
- `test` dominant → more cores help linearly; shard the tests.
- `mutants` dominant → out of the per-tree path, into a nightly sharded run.
- `build.noop` not near zero → something is invalidating the cache between runs;
  that is a correctness bug, not a speed one.

## What this does not tell you

Wall clock with N trees in flight, which is what you actually feel. That needs
the queue to run wide for an hour. `measure.py` gives you the per-tree cost and
the slot count; the felt latency follows from those two.
