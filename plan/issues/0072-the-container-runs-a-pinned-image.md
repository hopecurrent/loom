---
id: 0072-the-container-runs-a-pinned-image
blocked-by: [0071-the-agent-script-starts-a-container]
budget: 1
touches: [deploy/agent-container.sh, test/container-agent.test.ts]
brief: plan/issues/0072-the-container-runs-a-pinned-image.md
resolves: [runtime-agent-runs-in-container, runtime-config-from-environment]
approved: 2026-12-03
size: S
---
# The container runs the pinned image and a short environment

Accepted by the owner, 2026-12-03. Written by the principal.

The deployment's agent script runs pi on the desk under `sandbox-exec`, and its agent directory links to the owner's own `~/.pi/agent`. The spec's rule `runtime-agent-runs-in-container` asks for a container that holds only what the run needs.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The deployment and the agent script.

## What to build

- The script names the image by digest, from `LOOM_WORKER_IMAGE`. It refuses
  a tag and it refuses an unset variable.
- It passes the model, the thinking level, the git identity, and the
  usage file's path. It passes no other variable.

## Definition of done

`./checks` exits 0. `test/container-agent.test.ts` gains three cases: a tag refuses, an unset variable refuses, and a variable outside the list does not reach the fake `docker`. Each fails on the base.

## Verification

```sh
./checks
node --test test/container-agent.test.ts
./bin/loom issue check plan/issues/0072-the-container-runs-a-pinned-image.md
```

## Non-goals

- Limiting the container's network.
- Editing `LANES.md`.

## Surface delta

added: `LOOM_WORKER_IMAGE`

modified: `deploy/agent-container.sh`, `test/container-agent.test.ts`

## Size

S
