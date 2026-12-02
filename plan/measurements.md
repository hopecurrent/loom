# Measuring the loop

One task, `plan/issues/0025-the-plan-says-what-is-open.md`, run through the loop
in local mode on this desk: `loom enqueue`, `loom run`, `loom land`. The local
adapter is a child process (`design/needs.md`, `Runner`); the agent it runs lives
in the deployment's `var/agent.sh`, and loom learns nothing about it.

Price stays out of this file: `0001-2026-12-01-price-is-paused.md` defers the
cost clauses of `0011` until that lane closes.

## The runs

| run | how it ended | wall clock | tokens in / out | ledger row |
|---|---|---|---|---|
| 0025, attempt 1 | failed: `--repo` is a path, not a name | 1 ms | — | none |
| 0025, attempt 2 | failed: pi has no `--json`; the flag is `-p --mode json` | 428 ms | — | none |
| 0025, attempt 3 | failed: `--timeout` is milliseconds, so 2400 killed it at 2.4 s | 2.4 s | — | none |
| 0025 | **succeeded**; the commit carried the desk's own identity, so the push gate refused it | 127.7 s | 34 / 6343 | `0025#1`, unpriced |
| 0025b | **succeeded and landed**; the deployment names an identity, so the commit is `flax` | 161.2 s | 40 / 7453 | `0025b#1`, unpriced |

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

## The verdict

The local loop is fast enough to build with, for tasks this size: about three
minutes from enqueue to a landed commit, of which under a second is loom. What
does not yet exist is a priced run, by deferral, and a land through `loom land`:
both landings so far went through `git merge` because the lander's push meets the
push gate's history finding (`F7`).

## What the run found

| id | finding | where |
|---|---|---|
| F1 | a run that commits nothing reported `succeeded`; the branch existed at its base | fixed in `0026`, `src/runner.ts` |
| F2 | the ledger refused the row for a model with no rate, so a successful run recorded nothing | fixed in `0026`: `allowUnpriced`, marked in `rates_version` |
| F3 | the usage report landed in `var/var/usage/`, one `var/` too deep | fixed in `0026` |
| F4 | `checks` looked for the spec at the git dir's parent, which in the runner's layout is the bare directory | fixed in `0026` |
| F5 | a deployment error looks exactly like a failed agent, and enqueues a fix task | open |
| F6 | an empty home makes git invent an identity from the OS account: the desk's real name, hostname and address, all publication terms | open: the deployment names one, the loop still permits the fallback |
| F7 | the push gate keeps history findings for every commit, not only the new ones: its filter matches `commit <sha>:`, and the sanitizer also prints `<sha>:path:line:` | open; the fix belongs to the org's copy of the hook |

`F6` is the one to remember. The first landed run published nothing, and only
because the gate caught a commit authored by the owner's legal name.

## Reproducing it

```sh
./bin/loom enqueue --id=0025b --repo=loom --task=plan/issues/0025-the-plan-says-what-is-open.md
LOOM_ALLOW_UNPRICED=1 AGENT_CMD=$PWD/var/agent.sh ./bin/loom run --worker=desk
git fetch var/repos/loom.git job/0025b:job/0025b
git push -u origin job/0025b
./bin/loom land job/0025b
./bin/loom cost report
```

`F7` blocks that last step today, so the merge goes by hand:
`git merge --no-ff job/0025b`, then `./checks`.
