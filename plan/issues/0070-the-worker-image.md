---
id: 0070-the-worker-image
blocked-by: []
budget: 1
touches: [deploy/worker.Dockerfile, deploy/README.md, test/worker-image.test.ts]
brief: plan/issues/0070-the-worker-image.md
resolves: [runtime-agent-runs-in-container]
approved: 2026-12-03
size: S
---
# The worker image holds Node, git, and pi

Amended: 0008-2026-12-04-smaller-and-side-by-side.md—waits on no issue, and runs beside the tick

Accepted by the owner, 2026-12-03. Written by the principal.

The deployment's agent script runs pi on the desk under `sandbox-exec`, and its agent directory links to the owner's own `~/.pi/agent`. The spec's rule `runtime-agent-runs-in-container` asks for a container that holds only what the run needs.

Amendment `0005-2026-12-03-no-large-issues.md` split a larger issue into this one and its neighbours.

## Seam

The deployment and the image.

## What to build

- `deploy/worker.Dockerfile` replaces the Rust-era file. It holds Node 24,
  git, and pi at a pinned version from its published package.
- It holds no extensions and no MCP configuration.
- `deploy/README.md` says how to build it and how to read its digest.

## Definition of done

`./checks` exits 0. `test/worker-image.test.ts` reads the file and asserts a pinned base image, a pinned pi version, and no `COPY` from outside `deploy/`. With `LOOM_CONTAINER_SMOKE=1` it also builds the image.

## Verification

```sh
./checks
node --test test/worker-image.test.ts
./bin/loom issue check plan/issues/0070-the-worker-image.md
```

## Non-goals

- Running an agent in it (0071).
- Editing `LANES.md`.

## Surface delta

added: `test/worker-image.test.ts`

modified: `deploy/worker.Dockerfile`, `deploy/README.md`

## Size

S
