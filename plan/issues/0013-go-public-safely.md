---
id: 0013-go-public-safely
priority: 120
blocked-by: [0021, 0022]
touches: [LICENSE, README.md, CODEOWNERS, plan/PUBLISHING.md]
brief: plan/issues/0013-go-public-safely.md
---
# Task: publish, the decisions only the owner makes

Epic: `plan/goal.md`. Two things stand between this tree and a public
repository, and neither is a worker's: one legal decision, and the settings that
live on the org rather than in a file. Everything else this lane used to list is
now 0021 or 0022.

## Seam

the owner's hand: a licence, and five settings on the org

## What to build

- **Copy the org's licence; do not paraphrase it.** `spec/README.md:335`
  (`decided-one-license`) settles which one: a single licence, all rights reserved,
  kept in one place, the setup repo's `LICENSE`. A repository copies it and
  asks nothing. This tree already agrees with the decision everywhere it
  speaks: `README.md:16` says proprietary, and 53 files carry
  `SPDX-License-Identifier: LicenseRef-Proprietary`. What it does not do is copy
  it: `LICENSE` here is a paraphrase, and `diff setup/LICENSE LICENSE` shows it.
  Replace the paraphrase with the copy.
- **Secret scanning and push protection, on, before the repository is public.**
  Enabling them is retroactive: the scan of existing history is the audit, and
  the push is the gate.
- **A ruleset on `main`**: require the `checks` status, with the owner as a
  bypass actor, so `loom land` still pushes `main` directly.
- **`CODEOWNERS`**: keep it or delete it, and record which. It is the only
  native control over a pull request that edits `.github/workflows/checks.yml`,
  which no ruleset can protect by path.
- **Fork pull requests**: require approval for outside collaborators, or record
  that nothing is required.

## Invariants

1. The licence is a copy. The org keeps it in one place and a repository asks
   nothing (`decided-one-license`).
2. The owner still lands by lock; a contributor never bypasses the check.
3. No setting is a substitute for the tree being safe: 0021 and 0022 land
   first.
4. `plan/PUBLISHING.md` records every decision, so the next reader does not
   re-decide it.

## Mechanism, by tier

- Tier 3: the one licence, in the three places it is stated
- Tier 5: a stranger clones the repository and finds a licensed tree, and the
  org's settings say the scan is on
- Tier 6: `gh api` shows the scan and the ruleset; a `.env` cannot be pushed

## Steps

1. `LICENSE` becomes the setup repo's copy.
2. Secret scanning and push protection on.
3. The ruleset, with the owner as bypass actor.
4. `CODEOWNERS` and fork pull requests: decide and record.

## Definition of done

One licence, the decided one: `LICENSE` is the setup repo's `LICENSE`, byte for
byte, with no paraphrase left. The README's claim and the 53 SPDX headers
already agree with it, and they stay as they are.
Secret scanning and push protection are on for the org.
A ruleset on `main` requires `checks` and names the owner as a bypass actor.
`plan/PUBLISHING.md` records the `CODEOWNERS` and fork-PR decisions.

## Verification

```sh
./checks                                 # the tree still passes the bar
diff ~/hopecurrent/setup/LICENSE LICENSE  # nothing: the copy is the copy
gh api repos/:owner/:repo --jq '.security_and_analysis'
gh api repos/:owner/:repo/rulesets --jq '.[].name'
```

## Non-goals

- a contributor guide, or a pull request path for strangers
- opening the repository's issues to strangers
- a second required check
- hosting anything: the checks run in CI, the land runs on the desk

## Surface delta

changed: `LICENSE`, `README.md`, `CODEOWNERS` (kept or deleted), `plan/PUBLISHING.md`

## Size

S
