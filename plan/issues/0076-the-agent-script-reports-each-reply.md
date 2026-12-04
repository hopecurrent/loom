---
id: 0076-the-agent-script-reports-each-reply
blocked-by: [0051-the-day-cap]
budget: 1
touches: [deploy/agent.sh, test/agent-script.test.ts, GETTING-STARTED.md]
brief: plan/issues/0076-the-agent-script-reports-each-reply.md
resolves: []
approved: 2026-12-04
size: S
---
# The agent script reports each reply as it arrives

Accepted by the owner, 2026-12-04. Written by the principal. Replaces 0052.

0052 ran to its 30-minute limit on 4 Dec and landed no commit ($0.027). The
fault was the brief's. It told the worker to change the runner, and to write a
test that fails on the base. The runner was already right: it reads the usage
file when a run ends for any cause, and adds up every line
(`src/runner.ts:346`, `:551`, `:589`, `:620`). No such test can fail on the
base, so the worker changed how the runner stops a run to make one.

The defect is in the deployment's agent script. It writes the usage lines
once, after the agent has ended by itself (`var/agent.sh:100`). A stopped agent
never gets there, and the ledger says $0.

## Seam

The agent command. `src/runner.ts` does not change.

## What to build

- `deploy/agent.sh`, a reference agent script. It reads the agent's output one
  line at a time. For each finished reply it appends one line to
  `$LOOM_USAGE_FILE` at once, before it reads the next.
- The command it runs as the agent comes from `LOOM_AGENT_BIN`, so a test can
  name a fake.
- `GETTING-STARTED.md` tells a deployment to copy the reference script.

## Definition of done

`./checks` exits 0. `test/agent-script.test.ts` starts `deploy/agent.sh` with a
fake agent that prints two replies and then waits. The test polls the usage
file until it holds two lines, with a limit of ten seconds, and only then stops
the script. It uses no fixed sleep.

## Verification

```sh
./checks
node --test test/agent-script.test.ts
./bin/loom issue check plan/issues/0076-the-agent-script-reports-each-reply.md
```

## Non-goals

- Any change to `src/runner.ts`, or to how the runner stops a run.
- Changing the live deployment's script. The principal does that with the
  owner's go.
- Stopping a run for its cost (0053).
- Editing `LANES.md`.

## Surface delta

added: `deploy/agent.sh`, `test/agent-script.test.ts`, `LOOM_AGENT_BIN`

modified: `GETTING-STARTED.md`

## Size

S
