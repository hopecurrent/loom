---
id: 0013-go-public-safely
priority: 120
blocked-by: [0001]
touches: [CONTRIBUTING.md, CODEOWNERS, .github/workflows/checks.yml, LICENSE, README.md]
brief: plan/issues/0013-go-public-safely.md
---
# Task: Go public safely

Epic: `plan/goal.md`. Publish loom under the new org as an open-source repository, with a licence, a contributor path, and without leaking the internal infrastructure that `deploy/` currently describes.

## Seam

the public edge: what a stranger may read and what can land

## What to build

- `.github/workflows/checks.yml` runs `./checks` on `pull_request`, so a contributor's PR is checked
- `CODEOWNERS` covers `.loom/checks`, `plan/`, `.github/`, and the land script (written; the owner handle still needs to replace `@your-handle`)
- the decision on `references/*.txt` is recorded: vendor pages are not ours to republish, so they are excluded from the public tree and the notes cite URLs instead
- `scripts/no-secrets.sh` greps the tracked tree for: `BEGIN … PRIVATE KEY`, `sk-`, `ghp_`, `gho_`, `xox[baprs]-`, `AKIA`, a filled-in `*_KEY=`/`*_TOKEN=`/`*_SECRET=` assignment, any `.env` file, and the internal hostname
- `./checks` runs that script, so a secret cannot land even by accident
- secret scanning and push protection are enabled on the org
- `git grep -i hopecurrent` over tracked files returns nothing (excluding `research/` if it is published and genericised)
- `scripts/no-secrets.sh` fails on a deliberately planted `sk-…` in a temp tree, and passes on the real one
- a fresh clone runs `./checks` and passes with no private environment
- a PR from a fork triggers the workflow and its check is required
- `plan/PROTOCOL.md` still describes the only way `main` moves for the owner

## Invariants

1. no secret, no key, no internal host in the tree
2. the owner still lands by lock; contributors land by PR
3. `.loom/checks` and the workflow files are code-owned

## Mechanism, by tier

- Tier 3: `scripts/no-secrets.sh` runs in `./checks`
- Tier 5: a fresh clone passes the checks with no private environment
- Tier 6: a planted `sk-…` fails the check

## Steps

1. licence and README claim
2. remove the internal deploy bits
3. CI for contributor PRs, code owners, secret scanning

## Definition of done

`.github/workflows/checks.yml` runs `./checks` on a pull request.
`CODEOWNERS` covers `.loom/checks`, `plan/`, `.github/` and `checks`.
`scripts/no-secrets.sh` runs in `./checks` and catches a planted key.
The plan records the decision on `references/*.txt`.
A fresh clone passes `./checks` with no private environment.

## Verification

A planted `sk-` string fails `scripts/no-secrets.sh` in a temp tree.
A fresh clone runs `./checks` and passes.
A pull request from a fork runs the workflow, and the ruleset requires its check.

## Non-goals

- a second required check
- publishing the vendored reference pages
- a webhook or an app

## Surface delta

new: `scripts/no-secrets.sh`
changed: `.github/workflows/checks.yml`, `CODEOWNERS`, `checks`, `CONTRIBUTING.md`, `README.md`, `LICENSE`

## Size

M
