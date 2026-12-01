# 0008. PR handoff and auto-merge

Phase: 3 — pipeline · depends on: 0006,0007 · size: M

## Goal

Turn a finished run into a pull request a human can read in ten seconds, with
auto-merge armed so the merge queue does the landing.

## Definition of done

- [ ] the PR body is the template: what changed, checks run, what was not verified, surface delta, issue link
- [ ] auto-merge (squash) is armed on creation; the PR is not merged by loom
- [ ] a run whose branch did not change anything opens no PR and says so
- [ ] the PR is linked to the issue and the session

## Verification

a test renders the template from a fixture run; one real PR observed with auto-merge armed

## Non-goals

no review agent, no check App, no merge logic

## Surface delta

new: `src/github/pr.ts`, template in `src/github/templates.ts`
