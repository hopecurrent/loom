# 0012. Check App on merge groups; public-repo hardening

Phase: 5 — harden · depends on: 0005,0009 · size: M

## Goal

Make the verdict independent of the candidate: loom runs the bar from `main` on
the merge group and posts `loom/bar`, which the ruleset requires from the App.

## Definition of done

- [ ] on `merge_group`, loom fetches the group head, reads the bar from `main`, runs it, and posts the check
- [ ] the ruleset requires `loom/bar` from the App, and a candidate that edits `.loom/bar` or the workflow cannot satisfy it
- [ ] CODEOWNERS covers `.loom/bar`, `.github/workflows/**` and `plan/`
- [ ] a fork PR cannot reach the box: only merge groups are checked

## Verification

two branches that pass alone and fail together; one lands, one is rejected, and a third that edits the bar is refused

## Non-goals

no Windows or macOS checks; no Apple target

## Surface delta

new: `src/check.ts`, `merge_group` webhook branch, `CODEOWNERS`
