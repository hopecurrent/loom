---
id: 0022-the-secret-scan-is-not-ours
priority: 100
blocked-by: []
touches: [checks, scripts/, test/, AGENTS.md]
brief: plan/issues/0022-the-secret-scan-is-not-ours.md
---
# Task: the secret scan is not ours

Epic: `plan/goal.md`. `./checks` gained a 73-line secret scanner today. Two
gates already own that job, and both run earlier or wider: the org's sanitizer
in `.githooks/pre-push` (tree and history, against `.sanitize`), and GitHub push
protection at the push. The scanner in `./checks` runs after a push and is a
third, weaker copy.

## Seam

the publication gate → the two things that own it: the pre-push sanitizer, and
push protection

## What to build

- delete `scripts/no-secrets.sh` and `test/no-secrets.test.ts`
- delete the `./scripts/no-secrets.sh .` stage from `checks`
- `AGENTS.md`'s "no secrets in the tree" entry names the two real gates and
  stops saying the checks script greps for them

## Invariants

1. The terms check still runs before a push, and still reads `.sanitize` from
   the main checkout.
2. `./checks` gains no secret stage and no copy of the term list.
3. Nothing is lost: what the deleted script caught, push protection covers for
   keys and tokens, and the sanitizer covers for terms.

## Mechanism, by tier

- Tier 3: the deletion, and `./checks` passing without the stage
- Tier 6: a planted `sk-…` is refused at the push by push protection; a planted
  `.sanitize` term is refused by the hook

## Steps

1. Delete the script, the test, and the stage.
2. `AGENTS.md`.

## Definition of done

`scripts/no-secrets.sh` and `test/no-secrets.test.ts` are gone.
`checks` runs no secret stage.
`AGENTS.md` names `.githooks/pre-push` and push protection as the gates, and
claims no secret check of this repository's own.

## Verification

```sh
test ! -e scripts/no-secrets.sh
! grep -n no-secrets checks
sh -n .githooks/pre-push
./checks
```

## Non-goals

- a new scanner, or a vendored copy of one
- changing the spec's sanitizer
- a test of the hook: the tested copy of the hooks is the org's setup, not this
  repository (`.githooks/README.md`)
- turning on the org's secret scanning and push protection: that is 0013, and it
  is the owner's

## Surface delta

deleted: `scripts/no-secrets.sh`, `test/no-secrets.test.ts`
changed: `checks`, `AGENTS.md`

## Size

S
