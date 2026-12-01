---
id: 0020-no-credentials
priority: 35
blocked-by: []
touches: [src/runner.ts, test/runner.test.ts]
brief: plan/issues/0020-no-credentials.md
size: M
---
# No credentials in the workspace

A run inherits `HOME`, so the agent can read `~/.ssh` and `~/.git-credentials`
and push to the remote. That breaks the rule that a worker never holds a
credential that can write `main`, and `--no-verify` then skips the push gate.

## Seam

what a run can reach outside its worktree

## What to build

- `agentEnvironment` gives the child a per-run `HOME` under `var/home/<id>`.
  That directory holds no `.ssh`, no `.gitconfig`, no `.git-credentials`, and no
  key material.
- it sets `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` to `/dev/null`, and it
  clears `SSH_AUTH_SOCK`, `GIT_ASKPASS`, `SSH_ASKPASS`, and `GIT_SSH_COMMAND`.
- the allowlist stops passing the real `HOME`, `USER`, and `LOGNAME`.
- a test runs a fake agent that tries `git push origin` and reads `$HOME/.ssh`,
  and proves both fail. The run still records its own outcome.

## Invariants

1. a run holds no credential for the git remote
2. the run's home is per-run and empty of keys
3. the lander runs outside the run, in the dispatcher

## Definition of done

A fake agent that commits and runs `git push`, `ssh`, and
`cat ~/.ssh/id_ed25519` fails all three. `./checks` passes. A real run with
`AGENT_CMD` that tries to push prints a git authentication error and reports its
own outcome.

## Verification

`node --test test/runner.test.ts` passes, with a test that asserts
`[ ! -e "$HOME/.ssh" ]`, an empty `SSH_AUTH_SOCK`, and a failed `git push`.
A run with `AGENT_CMD` that calls `git push origin HEAD:main` exits failed and
the log holds the git refusal.

## Non-goals

- network egress filtering
- containerizing the runner
- the checks container, which is 0018
- the owner's own land, which needs the credential

## Surface delta

changed: `src/runner.ts`, `test/runner.test.ts`

## Size

M
