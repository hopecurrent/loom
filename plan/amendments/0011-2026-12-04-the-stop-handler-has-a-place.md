---
affects: [0073]
owner: the owner
expires: 0073
status: closed
---
# The stop handler has a place

On 2026-12-04 the worker for 0073 reached the 30-minute limit and made no
commit. The brief said the script runs `docker stop` and named no place for
it. The script ends in `exec node`, so no shell remains to catch a signal. The
worker wrapped the interpreter in a second shell with a trap, and that script
exited 0 on a stop.

The change is permanent. No deferral waits to expire, and the `Amended:` line
at the top of the issue is the catch-up.

## What the tree said

The line numbers are those of commit `c44dc8d`.

- `plan/issues/0073-a-stop-stops-the-container.md`, line 25: "- On `SIGTERM` or `SIGINT` the script runs `docker stop loom-<job id>` and"
- `plan/issues/0073-a-stop-stops-the-container.md`, line 31: "`./checks` exits 0. `test/container-agent.test.ts` gains a case that sends `SIGTERM` to the script and asserts that the fake `docker` received `stop loom-<job id>`. It fails on the base."

## What it says now

- The handler lives in the interpreter part of `deploy/agent-container.sh`,
  which owns the `docker run` child. The shell part stays as it stands.
- A stopped script exits 143.
- The issue describes the stand-in `docker` and the one new test case, and
  keeps the existing test helper as it stands.

## What each issue does

- `0073`: adds the handler in the interpreter part, and one test case.
