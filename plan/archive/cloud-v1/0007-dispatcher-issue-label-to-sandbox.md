# 0007. Dispatcher: issue label to sandbox

Phase: 3 — pipeline · depends on: 0004,0006 · size: L

## Goal

React to `issues.labeled` with `approved`, create a task, start a run, and hold
the lease. Five at a time, retried when a sandbox dies, refused when a late one
returns.

## Definition of done

- [ ] a webhook for `issues` with the `approved` label enqueues exactly one task, idempotent on the issue
- [ ] a semaphore caps concurrent runs at 5, configurable
- [ ] a run that dies is retried once, then the issue is labelled `needs:human`
- [ ] a result carrying a stale fence is refused and logged, not applied
- [ ] a run's state is visible at `GET /issues/:number`

## Verification

tests for idempotency, the semaphore, and the stale result; plus one manual run of a real issue

## Non-goals

no sessions, no PR, no fix loop

## Surface delta

new: `src/dispatch.ts`, `POST /webhook` issues branch, `GET /issues/:number`
