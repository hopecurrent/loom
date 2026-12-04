---
id: 0071-the-agent-script-starts-a-container
blocked-by: [0070-the-worker-image]
budget: 1
touches: [deploy/agent-container.sh, test/container-agent.test.ts]
brief: plan/issues/0071-the-agent-script-starts-a-container.md
resolves: [runtime-agent-runs-in-container]
approved: 2026-12-03
size: S
---
# The agent script starts a container with five mounts

Accepted by the owner, 2026-12-03. Written by the principal.

The deployment's agent script runs pi on the desk under `sandbox-exec`, and its agent directory links to the owner's own `~/.pi/agent`. The spec's rule `runtime-agent-runs-in-container` asks for a container that holds only what the run needs.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The runner and the agent command.

## What to build

- `deploy/agent-container.sh` is an agent script. It runs
  `docker run --rm --name loom-<job id>` with these mounts and no others:
  - the worktree, read-write, at the same path
  - the job's bare clone, read-write
  - the worker's `auth.json` and `settings.json`, read-only
  - the spec checkout, read-only, at the path `LOOM_SPEC_DIR` names
  - `AGENT-RULES.md`, read-only, at the path `LOOM_AGENT_RULES` names
- It parses pi's JSON stream into the usage file, one line per reply (0052).

## Definition of done

`./checks` exits 0. `test/container-agent.test.ts` uses a fake `docker` that records its arguments and fails on any mount outside the list. A second case asserts the usage lines. Each fails on the base.

## Verification

```sh
./checks
node --test test/container-agent.test.ts
./bin/loom issue check plan/issues/0071-the-agent-script-starts-a-container.md
```

## Non-goals

- The image's digest and the environment (0072).
- Stopping the container (0073).
- Editing `LANES.md`.

## Surface delta

added: `deploy/agent-container.sh`, `test/container-agent.test.ts`, `LOOM_SPEC_DIR`, `LOOM_AGENT_RULES`

## Size

S
