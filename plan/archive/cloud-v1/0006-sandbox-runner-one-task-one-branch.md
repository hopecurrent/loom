# 0006. Sandbox runner: one task, one branch

Phase: 3 — pipeline · depends on: 0005 · size: L

## Goal

Given a task (issue text, base SHA, branch name), start a sandbox, prepare the
workspace, run the agent command, run the repository's fast loop, and push
`job/<issue>`; return the head SHA and the log.

## Definition of done

- [ ] the image has Rust, the agent CLI, sccache pointed at R2, and nothing else
- [ ] the runner starts a `standard-3` sandbox, clones the base, runs the agent, and stops the sandbox even on failure
- [ ] the branch is pushed only when the agent's own fast loop passed, and only to `refs/heads/job/<issue>`
- [ ] the log and the head SHA are returned and recorded in the ledger
- [ ] peak RSS and wall clock are recorded per run

## Verification

one real issue end to end in a scratch repository, then the same task run twice to prove the cache

## Non-goals

no dispatcher, no PR creation, no fix loop

## Surface delta

new: `.docker/worker.Dockerfile`, `src/runner.ts`, `src/sandbox.ts`
