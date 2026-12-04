---
id: 0074-one-real-run-in-a-container
blocked-by: [0073-a-stop-stops-the-container]
budget: 1
touches: [test/container-smoke.test.ts, GETTING-STARTED.md, DESIGN.md]
brief: plan/issues/0074-one-real-run-in-a-container.md
resolves: [runtime-agent-runs-in-container]
approved: 2026-12-03
size: S
---
# One real run in a container, and the docs for it

Accepted by the owner, 2026-12-03. Written by the principal.

The deployment's agent script runs pi on the desk under `sandbox-exec`, and its agent directory links to the owner's own `~/.pi/agent`. The spec's rule `runtime-agent-runs-in-container` asks for a container that holds only what the run needs.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The deployment and loom.

## What to build

- `test/container-smoke.test.ts` runs only with `LOOM_CONTAINER_SMOKE=1`. It
  runs one job with a fake brief, colima, and the worker's key. It asserts that
  the branch holds a commit and that `docker ps -a` shows no `loom-` container
  afterwards.
- `GETTING-STARTED.md` says how to build the image, record its digest, start
  colima, and point a deployment at `deploy/agent-container.sh`.
- `DESIGN.md` says where the agent runs.

## Definition of done

`./checks` exits 0, and the smoke test skips there. The principal runs the smoke test once with the owner's go and reports its output.

## Verification

```sh
./checks
node --test test/container-smoke.test.ts
./bin/loom issue check plan/issues/0074-one-real-run-in-a-container.md
```

## Non-goals

- Switching the live deployment to the container. The owner decides that after the smoke run.
- Linux hosts.
- Editing `LANES.md`.

## Surface delta

added: `test/container-smoke.test.ts`

modified: `GETTING-STARTED.md`, `DESIGN.md`

## Size

S
