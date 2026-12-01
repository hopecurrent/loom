# 0009. Issue gate

Phase: 3 — pipeline · depends on: 0002 · size: S

## Goal

Refuse work that cannot be verified. An issue is approved only if it states a
definition of done, a verification plan, non-goals, a surface delta and a size.

## Definition of done

- [ ] an Actions workflow runs on `issues` open/edit and on a `/approve` comment
- [ ] the verdict is a label (`approved` or `needs:spec`) plus one comment naming exactly what is missing
- [ ] an issue without a verification plan cannot receive `approved`
- [ ] the gate itself is code-owned and its workflow is required by the ruleset

## Verification

five fixture issues (one good, four missing one demand each) and a test asserting the label for each

## Non-goals

no model-based judgement; the first version is a checklist parser

## Surface delta

new: `.github/workflows/issue-gate.yml`, `scripts/issue-gate.mjs`
