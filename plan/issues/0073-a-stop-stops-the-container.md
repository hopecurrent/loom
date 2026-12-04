---
id: 0073-a-stop-stops-the-container
blocked-by: [0072-the-container-runs-a-pinned-image]
budget: 1
touches: [deploy/agent-container.sh, test/container-agent.test.ts]
brief: plan/issues/0073-a-stop-stops-the-container.md
resolves: [runtime-stop-stops-everything]
approved: 2026-12-03
size: S
---
# A stop stops the container

Accepted by the owner, 2026-12-03. Written by the principal.

The deployment's agent script runs pi on the desk under `sandbox-exec`, and its agent directory links to the owner's own `~/.pi/agent`. The spec's rule `runtime-agent-runs-in-container` asks for a container that holds only what the run needs.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The runner's stop and the agent script.

## What to build

- On `SIGTERM` or `SIGINT` the script runs `docker stop loom-<job id>` and
  exits. The runner sends `SIGTERM` before `SIGKILL` (0034), so a cancel, a
  timeout, or a cap stops the container.

## Definition of done

`./checks` exits 0. `test/container-agent.test.ts` gains a case that sends `SIGTERM` to the script and asserts that the fake `docker` received `stop loom-<job id>`. It fails on the base.

## Verification

```sh
./checks
node --test test/container-agent.test.ts
./bin/loom issue check plan/issues/0073-a-stop-stops-the-container.md
```

## Non-goals

- Sweeping a container that a `SIGKILL` or a power loss left.
- Editing `LANES.md`.

## Surface delta

modified: `deploy/agent-container.sh`, `test/container-agent.test.ts`

## Size

S
