---
id: 0018-checks-work-area
priority: 25
blocked-by: []
touches: [scripts/work-area.sh, test/work-area.test.ts, checks, .githooks/pre-commit, .githooks/pre-push]
brief: plan/issues/0018-checks-work-area.md
size: M
---
# A work area for the checks

The bar assumes a fresh checkout with the spec at `spec/`. GitHub provides that.
The desk checkout does not. It carries the working tree, an ignored `spec`
symlink, and the untracked `.sanitize`. A symlink hides the dependency and lets
the live tree stand in for a clone. This lane builds the same shape locally.

## Seam

the tree a local check runs in

## Research

This item read `nektos/act` at `9ae6f10`, shallow-cloned to `/tmp/act` and not
committed. Act runs a workflow in a container. `cmd/root.go` offers `--bind`,
and `pkg/runner/run_context.go` mounts the host workdir into the container
instead of copying it. `actions/checkout` clones with `go-git` in
`pkg/runner/step_action_remote.go` and `pkg/common/git`. Act is production
ready and the closest match to GitHub. It needs a container runtime, and this
desk has none: no `docker`, `podman`, or `colima`.

A plain `git clone` gives the same two directories without a container. A local
clone uses hardlinks, so it costs little. `git clone --shared` borrows objects
and leaves an area that breaks when the source moves, so avoid it. A
`git worktree` shares `.git` with the desk and is not a clone. The
`devcontainers/cli` tool is the other candidate, and it needs a container
runtime too.

The decision is a script with a real clone and a real spec clone as tier 1.
Tier 2, an optional `act` run of the workflow, waits for a container runtime,
and its own lane.

## What to build

- `scripts/work-area.sh [ref]` makes a throwaway clone outside the repository,
  checks out `ref`, and clones the spec into `spec/` inside that clone.
- it copies `.sanitize` from the main checkout when that file exists, because a
  fresh clone carries no terms and the secret scan must see them.
- it runs `npm ci` and `./checks` in the clone, prints the path, and removes the
  clone after a pass. `--keep` keeps it.
- `checks` and both hooks read `SPEC` when set, else `spec/` in the checkout. No
  code creates a symlink.

## Invariants

1. the desk checkout stays untouched: `git status --porcelain` reads the same
   before and after
2. the work area holds a real `spec/` clone, never a link
3. a red commit fails the script and names the failing stage

## Definition of done

`./scripts/work-area.sh HEAD` exits 0 on `main` and prints one path outside the
repository. That path holds `spec/.git`, the repository clone, and
`node_modules`. `git status --porcelain` in the desk stays empty. A branch with
a failing test makes the script exit non-zero, and the output names the test.

## Verification

`./scripts/work-area.sh HEAD` exits 0 and prints the path.
`git status --porcelain` before and after reads empty.
A scratch branch with a failing `test/zzz.test.ts` makes it exit 1 and the log
names `planted red`.
`SPEC=../spec ./checks` passes in the desk with no `spec/` link.

## Non-goals

- installing Docker, Colima, or act
- changing `.github/workflows/checks.yml`
- replacing the scratch worktree in `src/land.ts`
- caching `node_modules` between areas

## Surface delta

new: `scripts/work-area.sh`, `test/work-area.test.ts`
changed: `checks`, `.githooks/pre-commit`, `.githooks/pre-push`

## Size

M
