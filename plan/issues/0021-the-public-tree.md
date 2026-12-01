---
id: 0021-the-public-tree
priority: 95
blocked-by: []
touches: [references/, .gitignore, README.md, research/, plan/PUBLISHING.md]
brief: plan/issues/0021-the-public-tree.md
---
# Task: the public tree

Epic: `plan/goal.md`. What a stranger can read in the tracked tree at HEAD is
what publishing means. Eighty-one vendored pages are not ours to republish, and
the README still promises a contributor path this project does not run.

## Seam

the tracked tree at HEAD → a stranger who clones it

## What to build

- The 81 pages are already out of the tracked tree and `.gitignore` holds the
  pattern; `references/INDEX.md` already lists every page as `file | url`. What
  is left is the citations, the README, and the decision.
- Every citation of `../references/<page>.txt` in `research/` and `plan/` becomes
  the URL the index gives for that page. About 101 sit across 13 files. A
  page the index gives no URL for is left alone and named in `plan/PUBLISHING.md`
  as "source not recorded": do not invent a URL.
- `references/INDEX.md` gains one sentence: the pages are held on this desk and
  are not republished.
- `README.md` stops promising a contributor path. The owner lands by lock, CI
  runs the checks on a push, and no pull request is required.
- `plan/PUBLISHING.md` records the decision in one paragraph: vendor pages are
  not ours to republish, so the tree cites URLs instead.

## Invariants

1. Nothing in the tracked tree is a page we may not republish.
2. The local copies stay on the desk; citations still resolve on this machine.
3. No invented source: a citation changes only to a URL its page states.
4. `references/repos.md` still names the repositories a worker should read.

## Mechanism, by tier

- Tier 3: the untracking and the citation rewrite, checked by `git grep`
- Tier 5: read `git ls-files references` as a stranger would: an index and a list
  of repositories, no vendor pages

## Steps

1. Read `references/INDEX.md` as the mapping.
2. Rewrite the citations in `research/` and `plan/` to URLs.
3. `references/INDEX.md`, `README.md`, and `plan/PUBLISHING.md`.

## Definition of done

No `.txt` page is tracked under `references/`.
No citation in `research/` or `plan/` names a `../references/…txt` page that the
index gives a URL for; each such citation names the URL.
`references/INDEX.md` says the pages are not republished.
`README.md` describes the land path the project actually runs.
`plan/PUBLISHING.md` records the decision.

## Verification

```sh
git ls-files references | grep '\.txt$'      # prints nothing
git grep -n '\.\./references/.*\.txt' -- research plan design specs   # nothing
./checks
```

## Non-goals

- deleting the local copies
- altering the content of any page
- a licence decision, or a contributor guide: that is 0013, and it is the
  owner's
- rewriting the arguments in `research/`

## Surface delta

new: `plan/PUBLISHING.md`
changed: `references/INDEX.md`, `README.md`, citations in `research/` and `plan/`

## Size

M
