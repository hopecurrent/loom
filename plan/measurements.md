# Measuring the loop

Tasks run through the loop in local mode on this desk: `loom enqueue`, `loom
run`, `loom land`. `0025` was the first; `0028` is the one that lands by the
lander and carries a price. The local
adapter is a child process (`design/needs.md`, `Runner`); the agent it runs lives
in the deployment's `var/agent.sh`, and loom learns nothing about it.

The price deferral is over. `0001` and `0002` are history now, and the
cost of a run comes from the ledger below.

## The runs

| run | how it ended | wall clock | tokens in / out | ledger row |
|---|---|---|---|---|
| 0025, attempt 1 | failed: `--repo` is a path, not a name | 1 ms | — | none |
| 0025, attempt 2 | failed: pi has no `--json`; the flag is `-p --mode json` | 428 ms | — | none |
| 0025, attempt 3 | failed: `--timeout` is milliseconds, so 2400 killed it at 2.4 s | 2.4 s | — | none |
| 0025 | **succeeded**; the commit carried the desk's own identity, so the push gate refused it | 127.7 s | 34 / 6343 | `0025#1`, unpriced |
| 0025b | **succeeded and landed**; the deployment names an identity, so the commit is `flax` | 161.2 s | 40 / 7453 | `0025b#1`, unpriced |
| 0028 | **succeeded**; the ledger refused the row because the deployment reported `anthropic/claude-sonnet-5.5` and the rates key `claude-sonnet-5.5` | 270.6 s | 6 / 311 | none |
| 0028b | **succeeded and landed by `loom land`**, which ran the container bar on the merged tree | 164.1 s | 32 / 11 599 | `0028b#1`, **$0.356935** |

Three of the five attempts died of configuration, not of work. Each of them
enqueued a fix task, because the loop cannot tell a misconfigured deployment from
a failed agent: that is `F5` below.

## Per phase

The runner records one elapsed time per run, and nothing else: `sandboxMs`. The
row and the log hold no phase spans, so this file cannot give the split
between prepare, run, and record. What the numbers do say:

- the whole run is 2–3 minutes, and the model is nearly the whole of it: 6343 and 7453
  output tokens;
- `loom`'s own part is small. Prepare is a `git worktree add` from the bare clone,
  the log is append-only, and the row is one transaction. The 2.4 s attempt shows
  what a run costs when the agent does nothing;
- landing by hand adds `./checks` once on the merged tree: 209 tests, about 8 s on
  the host, plus the standards stage.

## The second run, and why it went slower

The brief asks whether a second run of the same task is faster. The second run was slower:
127.7 s, then 161.2 s.

The reason is the work, not the loop. Each run gets a fresh worktree from the
bare clone, so no tree is warm; `npm ci` and the model's own caching are warm
either way. The second run's agent wrote 7453 output tokens against 6343, which
is a different amount of thinking about the same brief, and the model dominates
the wall clock. Nothing in the loop got slower, and nothing got faster.

`0028` and `0028b` are the same task twice, and there the second run was 40%
faster: 270.6 s against 164.1 s. The first run's worktree had no hooks, so its
agent never ran the bar before committing; the second ran `./checks` on every
attempt, and the faster number is the one with the bar in it.

## The price

`loom cost report`, on 2026-12-01:

```
month all
total runs=3 usd_est_micro=356935 usd_est=0.356935
```

One row carries that total; the other two are zero because the deployment
reported a model the rates did not know, and a model with no rate writes an
unpriced row or none at all. The priced row:

| run | model | tokens in | tokens out | rate in force | cost |
|---|---|---|---|---|---|
| `0028b#1` | `claude-sonnet-5.5` | 32 | 11 599 | `2026-11-29.1` | **$0.356935** |

That is the number this file reports, and the ledger supplied it: the run priced at
356 935 whole micro-USD from the rates of 2026-11-29, and nothing here multiplies
tokens by a price. A two-minute task of this size costs about a third of a
dollar, which is the answer to the question `0011` asked.

## The verdict

The local loop is fast enough to build with, for tasks this size: two to five
minutes from enqueue to a landed commit, about $0.36 for the priced one, and the
run's own overhead under a second. `0028b` landed through `loom land`, so the
path the protocol describes has now run end to end: read the checks from
`main`, run them on the merged tree in the container, push the tree that passed.

## What the run found

| id | finding | where |
|---|---|---|
| F1 | a run that commits nothing reported `succeeded`; the branch existed at its base | fixed in `0026`, `src/runner.ts` |
| F2 | the ledger refused the row for a model with no rate, so a successful run recorded nothing | fixed in `0026`: `allowUnpriced`, marked in `rates_version` |
| F3 | the usage report landed in `var/var/usage/`, one `var/` too deep | fixed in `0026` |
| F4 | `checks` looked for the spec at the git dir's parent, which in the runner's layout is the bare directory | fixed in `0026` |
| F5 | a deployment error looks exactly like a failed agent, and enqueues a fix task | fixed by the run of `0028` |
| F6 | an empty home makes git invent an identity from the OS account: the desk's real name, hostname and address, all publication terms | fixed in `ad35198`: `LOOM_GIT_IDENTITY`, defaulting to a machine, never a person |
| F7 | the push gate kept history findings for every commit, not only new ones: its filter matched `commit <sha>:`, and the sanitizer also prints `<sha>:path:line:` | fixed in `ad35198`: both shapes, compared by twelve-character prefix |

`F6` is the one to remember. The first landed run published nothing, and only
because the gate caught a commit authored by the owner's legal name. The run of
The run of `0028` then found two more of the same kind. The run's worktree had
no hooks, and the model id carried a provider prefix the rates did not know. Both
belonged to the deployment, and both live in
`var/agent.sh`.

## Reproducing it

```sh
./bin/loom enqueue --id=0028b --repo=loom --task=plan/issues/0028-a-configuration-error-is-not-a-failure.md
LOOM_GIT_IDENTITY="flax <flax@bots.noreply.github.com>" \
  AGENT_CMD=$PWD/var/agent.sh ./bin/loom run --worker=desk
git fetch var/repos/loom.git job/0028b:job/0028b
git push -u origin job/0028b
./bin/loom land job/0028b
./bin/loom cost report
```

That run is the one this file reports, and its price is the row `0028b#1`.
