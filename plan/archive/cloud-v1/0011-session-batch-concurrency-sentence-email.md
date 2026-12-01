# 0011. Session: batch, concurrency, sentence, email

Phase: 4 — loop · depends on: 0007,0010 · size: M

## Goal

The unit the owner actually uses: N issues in one batch, a wall-clock ETA, one
message at the end.

## Definition of done

- [ ] `POST /sessions` takes a list of issues and a deadline, and returns a session id
- [ ] the session holds concurrency, an ETA and per-issue state
- [ ] session close sends one email with the sentence: landed, failed with reason, needs a decision
- [ ] `GET /sessions/:id` returns the same sentence as JSON, for a voice assistant

## Verification

a session of three real issues produces one email and one JSON, and the sentence matches the per-issue states

## Non-goals

no dashboard, no per-issue email

## Surface delta

new: `src/session.ts`, `POST /sessions`, `GET /sessions/:id`, email sender
