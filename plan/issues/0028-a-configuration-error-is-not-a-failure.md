---
id: 0028-a-configuration-error-is-not-a-failure
priority: 86
blocked-by: []
touches: [src/runner.ts, src/fix.ts, test/runner.test.ts, test/fix.test.ts]
brief: plan/issues/0028-a-configuration-error-is-not-a-failure.md
---
# A configuration error is not a failure

Epic: `plan/goal.md`. The first real runs of the loop failed four times, and
three of those were the deployment, not the agent: `--repo` named a repository
that is not a directory, `LOOM_GIT_IDENTITY` read `flax` with no address, and the
ledger refused the row for a model with no rate. Each one spent an attempt and
queued a fix task, so a typo arrived as work for another agent.

## Seam

a run that cannot start ↔ the fix loop that answers failed work

## What to build

- `src/runner.ts`: the runner records a failure the deployment caused with the
  reason `configuration`, and its log names the setting and the value it read. The four
  cases that count: a `repo` that resolves to no repository, a timeout that is
  not a whole number of milliseconds, a malformed `LOOM_GIT_IDENTITY`, and a
  ledger row refused because no rate prices the model.
- `src/fix.ts`: `failureFromRun` returns nothing for a `configuration` failure,
  so it queues no fix task and spends no attempt on work nobody can do.
- `test/runner.test.ts` and `test/fix.test.ts`: each of the four cases leaves no
  `var/fix/` file, and a genuine work failure still queues one.

## Invariants

1. A configuration failure queues no fix task. The fix loop answers work.
2. The log names the setting and the value, so the operator can fix it without
   reading the source.
3. A work failure still queues one fix task per failed head. A second failure
   at that head is the same task.
4. The ledger still refuses to guess a price. What changes is what happens to
   the run around that refusal.

## Mechanism, by tier

- Tier 3, a named reason, and a `failureFromRun` that returns nothing for it
- Tier 5, a real run with a `repo` that is not a directory leaves `var/fix/` empty
- Tier 6, a planted malformed identity leaves no fix task and a log line naming it

## Steps

1. `src/runner.ts`: the reason and the four cases.
2. `src/fix.ts`: the fix loop ignores it.
3. Both test files.

## Definition of done

A run that fails for a configuration reason carries that reason and a log line
naming the setting.
Such a run leaves `var/fix/` empty and queues no job.
A run that fails at work still queues exactly one fix task.
`./checks` passes.

## Verification

```sh
node --test test/runner.test.ts test/fix.test.ts
./bin/loom enqueue --id=x --repo=no-such-repo --task=plan/issues/0028-a-configuration-error-is-not-a-failure.md
AGENT_CMD=$PWD/var/agent.sh ./bin/loom run --worker=desk   # no fix task appears
ls var/fix 2>/dev/null                                     # prints nothing
```

## Non-goals

- a retry of a configuration failure
- a fix task that changes the deployment
- a validation pass over every setting before a run starts
- refusing a run for a setting that only matters later

## Surface delta

changed: `src/runner.ts`, `src/fix.ts`, `test/runner.test.ts`, `test/fix.test.ts`

## Size

M
