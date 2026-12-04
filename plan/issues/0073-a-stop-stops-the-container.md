---
id: 0073-a-stop-stops-the-container
blocked-by: [0072-the-container-runs-a-pinned-image]
budget: 1
touches: [deploy/agent-container.sh, test/container-agent.test.ts]
brief: plan/issues/0073-a-stop-stops-the-container.md
resolves: [runtime-stop-stops-everything]
approved: 2026-12-04
size: S
---
# Stop the container when the agent script receives a stop signal

Accepted by the owner, 2026-12-04. Written by the principal.

Amended: 0011-2026-12-04-the-stop-handler-has-a-place.md—the handler goes in the interpreter part; a stopped script exits 143; the issue describes the test

The deployment's agent script runs pi on the desk under `sandbox-exec`. The spec's rule `runtime-agent-runs-in-container` asks for a container that holds only what the run needs. A cancel, a timeout or a cap must stop that container too.

The script's last line is `exec node`, so no shell remains to catch a signal. The interpreter part already owns the `docker run` child, and `deploy/agent.sh` handles the two signals in the same place.

## Seam

The agent command. `src/runner.ts` does not change.

## What to build

In the interpreter part of `deploy/agent-container.sh`, and nowhere else:

- A handler for `SIGTERM` and for `SIGINT` starts `docker stop <name>`, once,
  with the name the run gave its container.
- The script then waits for the `docker run` child to close, as it does now,
  and exits 143.
- The shell part before `exec node` stays as it stands.

In `test/container-agent.test.ts`:

- The stand-in `docker` appends each call's arguments to a second file,
  `calls`, one call per line. The `argv` file stays as it stands.
- With `FAKE_DOCKER_WAITS=1`, a `run` call waits until a file named `stopped`
  exists in the log directory. A `stop` call creates that file.
- One new case starts the script without waiting for it, polls `calls` until
  it holds a `run` line, sends `SIGTERM`, and waits for the script to close.
- `withRig` stays as it stands. The new case makes its own directory, or uses
  a second helper beside `withRig` that awaits its body.

## Invariants

- A stop names the container the run started: `stop loom-<job id>`. The new case holds this.
- A stopped script exits 143. The new case holds this.
- The seven existing cases pass unchanged. `./checks` holds this.

## Definition of done

`./checks` exits 0. The new case asserts that `calls` holds `stop loom-<job id>` and that the script's exit status is 143. It fails on the base: there the script has no handler, and `calls` holds no `stop` line.

The new case polls with a limit of ten seconds, and uses no fixed sleep.

## Verification

```sh
./checks
node --test test/container-agent.test.ts
./bin/loom issue check plan/issues/0073-a-stop-stops-the-container.md
```

## Non-goals

- A `trap` in the shell part, or a second shell around the interpreter.
- Any change to `src/`.
- Removing a container that a `SIGKILL` or a power loss left.
- A real container. The stand-in `docker` is the only one this issue starts.
- Editing `LANES.md`.

## Surface delta

modified: `deploy/agent-container.sh`, `test/container-agent.test.ts`

## Size

S
