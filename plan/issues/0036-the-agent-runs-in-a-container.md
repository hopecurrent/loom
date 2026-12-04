---
id: 0036-the-agent-runs-in-a-container
blocked-by: [0034-cancel-a-job, 0035-state-outside-the-tree]
budget: 3
touches: [deploy/, test/container-agent.test.ts, README.md, GETTING-STARTED.md, DESIGN.md, LANES.md]
brief: plan/issues/0036-the-agent-runs-in-a-container.md
resolves: [runtime-agent-runs-in-container, runtime-stop-stops-everything]
size: L
---
# The agent runs in a container

Amended: 0005-2026-12-03-no-large-issues.md—split into 0070 to 0074; this issue does not run

Accepted by the owner, 2026-12-03. Written by the principal.

Today the deployment's agent script runs pi on the desk under `sandbox-exec`.
Its agent directory links to the owner's own `~/.pi/agent` for `bin`,
`extensions`, `mcp.json`, `models.json` and `prompts`. A worker thus runs the
owner's extensions and MCP servers, and only a preflight check stands between it
and the owner's credentials. The spec's rule `runtime-agent-runs-in-container`
(accepted 2026-12-03) asks for a container that holds only what the run needs.

The runner does not change. The agent command (`AGENT_CMD`) stays the seam: the
deployment's agent script starts a container instead of a process.

## Seam

The runner and the agent command. Loom hands the command a worktree, a task, a
log and a usage file, as today.

## What to build

- `deploy/worker.Dockerfile`, replacing the Rust-era file. It holds Node 24, git, and pi
  at the version the desk runs, installed from its published package. No
  extensions, no MCP configuration.
- `deploy/agent-container.sh`, the agent script a deployment copies to its state
  root. It runs `docker run --rm --name loom-<job id>` with these mounts and no
  others:
  - the worktree, read-write, at the same path
  - the job's bare clone, read-write (a worktree's commits land in it)
  - the worker's `auth.json` and `settings.json`, read-only
  - the spec checkout and `AGENT-RULES.md`, read-only, at the paths the
    deployment names in `LOOM_SPEC_DIR` and `LOOM_AGENT_RULES`
- It names the image by digest, from `LOOM_WORKER_IMAGE`, and refuses a tag.
- It passes the model, the thinking level, the git identity, and the usage file
  path, and nothing else from the environment.
- On `SIGTERM` or `SIGINT` it runs `docker stop loom-<job id>` and exits. 0034's
  runner sends `SIGTERM` before `SIGKILL`, so a cancel or a timeout stops the
  container.
- It parses pi's JSON stream into the usage file, as `agent.sh` does today.
- `GETTING-STARTED.md` says how to build the image, record its digest, and start
  colima.

## Invariants

1. The container cannot read the desk's home, `~/.pi`, or another repository.
   (Tier 2: the files are absent from the container. Held at tier 6 by a test
   with a fake `docker` that records its arguments and fails on any mount not in
   the list in What to build.)
2. Stopping the run stops the container. (Tier 6: a test sends `SIGTERM` to the
   script and asserts that the fake `docker` received `stop loom-<job id>`.)
3. The image is the one the deployment pinned. (Tier 6: a test passes a tag and
   asserts the refusal.)

## Definition of done

`./checks` exits 0. `test/container-agent.test.ts` passes with the fake
`docker`, and each of its cases fails against `var/agent.sh` as it stands. One
real run with colima, a fake brief and the worker key completes, its branch
holds a commit, and `docker ps -a` shows no `loom-` container afterwards. The
real run is opt-in (`LOOM_CONTAINER_SMOKE=1`) and its output goes in the lane's
closing commit.

## Verification

```sh
./checks
node --test test/container-agent.test.ts
LOOM_CONTAINER_SMOKE=1 node --test test/container-agent.test.ts
./bin/loom issue check plan/issues/0036-the-agent-runs-in-a-container.md
```

## Non-goals

- Limiting the container's network. It reaches OpenRouter and nothing checks
  where else.
- Sweeping containers left by a worker killed with `SIGKILL` or a machine that
  went down. Reap does not know about containers.
- MCP servers or extensions for workers.
- Linux hosts and the server layout in `deploy/README.md`.

## Surface delta

added: `deploy/agent-container.sh`, `test/container-agent.test.ts`, `LOOM_WORKER_IMAGE`, `LOOM_SPEC_DIR`, `LOOM_AGENT_RULES`

modified: `deploy/worker.Dockerfile`, `deploy/README.md`, `GETTING-STARTED.md`, `DESIGN.md`, `LANES.md`

## Size

L
