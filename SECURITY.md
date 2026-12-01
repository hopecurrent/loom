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
- `.github/identity.sh`
- the units and the image in `deploy/`

## Out of scope

- a vulnerability in a target repository's own checks
- the model provider or the agent harness
- a machine an attacker already controls

## What this repository does

- `.githooks/pre-push` runs the org's sanitizer over the tree and the history.
  It refuses a term this desk must not publish.
- GitHub push protection refuses a key or a token at the push.
- `./checks` runs the issue gate on every brief, so a task states how a
  reviewer proves it.
- `.github/identity.sh` refuses a commit author that the owner has not cleared
  for publication.
- `loom land` reads the checks from `main` and refuses a candidate that edits a
  policy path.
- A worker holds no credential that can write `main`.
