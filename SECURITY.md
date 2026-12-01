# Security policy

## Supported versions

`main` and the latest release receive fixes. Older tags receive none.

## Reporting a vulnerability

Report it through GitHub's private vulnerability reporting on this repository.
Do not open a public issue.

Include the version, the command, and the smallest reproduction you have. The
owner acknowledges within seven days and sends a fix or a plan.

## Scope

- the broker, the runner, the lander, and the session in `src/`
- `checks`, `.loom/checks`, and the hooks in `.githooks/`
- `scripts/no-secrets.sh` and `.github/identity.sh`
- the units and the image in `deploy/`

## Out of scope

- a vulnerability in a target repository's own checks
- the model provider or the agent harness
- a machine an attacker already controls

## What this repository does

- `./checks` runs `scripts/no-secrets.sh` on the tracked tree and fails on a
  key, a token, a filled-in credential, or a term this desk must not publish.
- `./checks` runs the issue gate on every brief, so a task states how a
  reviewer proves it.
- `.github/identity.sh` refuses a commit author that the owner has not cleared
  for publication.
- `loom land` reads the checks from `main` and refuses a candidate that edits a
  policy path.
- A worker holds no credential that can write `main`.
