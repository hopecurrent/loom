# 0005. GitHub App: identity, token, check run

Phase: 2 — core · depends on: 0002 · size: M

## Goal

A GitHub App that can authenticate as itself, obtain an installation token, and
post a check run on a commit — the identity the check provider and the PR handoff
both need.

## Definition of done

- [ ] the Worker signs an RS256 JWT with a secret binding and exchanges it for an installation token, cached until expiry
- [ ] `POST /_github/check` creates a check run on a given SHA and updates it to completed
- [ ] the App's permissions are exactly `checks:write`, `contents:read`, `pull_requests:write`, `metadata:read`
- [ ] a webhook route verifies `X-Hub-Signature-256` and rejects a bad signature with 401

## Verification

a test verifies the signature path with a known payload; a manual run against a scratch repository shows the check on the commit

## Non-goals

no bar execution, no merge queue, no App UI

## Surface delta

new: `src/github/app.ts`, `src/github/checks.ts`, `POST /_github/check`, webhook route
