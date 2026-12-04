# Contributing

Loom is small on purpose: one broker, one runner, one land. Read
`plan/PLAN.md` for what is being built, `plan/PROTOCOL.md` for how work lands,
and this file for how to get a change accepted.

## Where the rules are

The org's rules live in the spec, and this repository points at them: writing in
`../spec/WORKING.md` (`W-` rules) and `../spec/docs/09-technical-writing-standards.md`,
commits and hooks through `../spec/` and the setup repo's tested copy
(`.githooks/README.md`). A rule is changed in the spec, at the owner's word, and
every repo picks it up.

## The checks are the review

```sh
./checks        # node --test, eslint and tsc --noEmit
```

The review is mechanical and recorded, not a thread to win: `./checks` runs on the
pull request, and the same check runs on the merged group before a land. What a
reviewer adds is the one thing a command cannot: whether the *intent* is right.
That is a comment on the PR, not a second gate. Do not add a second way to check.

## Tasks and commits

- A task is a markdown file in `plan/issues/` with **Goal**, **Definition of
  done**, **Verification**, **Non-goals**, **Surface delta**. The issue gate
  (`loom issue check`, which lands with 0008) refuses one that is missing any of them.
- One task, one branch, one land. Do not fix two things in one commit.
- Commit messages: `<type>(<scope>): <what>` with `why:`, `checks:`,
  and `not-verified:`. `not-verified` is what people read.

## What will be refused

- a change that weakens `.loom/checks`, the policy checks, or the land protocol;
- a secret, a key, an internal hostname, or a `.env` file anywhere in the tree;
- a test that cannot fail (the land checks the diff, `plan/PROTOCOL.md` says why);
- a task that edits another task's surface.

## Pull requests

Contributors open PRs; CI runs `./checks` on them. The owner does not: loom's own
work lands by `loom land` once 0007 lands. That command merges `main`, runs the
checks read from `main`, and pushes under a lock. Both paths enforce the same four rules.

## Licence

Proprietary. By contributing you grant the owners a licence to your work under the same terms.

## Working by hand

Work in a worktree. `~/hopecurrent/loom` is the primary checkout: read there,
and do not commit there. A commit made there parks the one tree every session
and the owner read on a branch nobody named, and the next session inherits it.

```sh
git -C ~/hopecurrent/loom worktree add -b <lane> ~/hopecurrent/loom-<lane> main
cd ~/hopecurrent/loom-<lane>
npm ci        # once per worktree; half a second from the npm cache
```

Run `npm ci` in a new worktree. Git ignores `node_modules/`, so a fresh
worktree has none, and `./checks` needs `eslint` and `tsc` from it. It took half
a second here, from the npm cache. `.githooks/pre-commit` refuses a commit made
in the primary checkout on a branch; that is the rule, not a warning.

Name the branch in the `LANES.md` row before the first commit, and close the row
when it merges (`work-item-file-in-repo`).
