---
id: 0018-checks-work-area
priority: 25
blocked-by: []
touches: [scripts/work-area.sh, scripts/checks-container.sh, test/work-area.test.ts, .loom/checks, .githooks/pre-commit, .githooks/pre-push]
brief: plan/issues/0018-checks-work-area.md
size: M
---
# A work area for the checks

The bar assumes a fresh checkout with the spec at `spec/`, and CI runs it on
Ubuntu. The desk checkout provides neither. A symlink hides the dependency and
lets the live tree stand in for a clone. This lane runs the bar in a Linux
container, the way CI runs it.

## Seam

the tree and the operating system a local check runs in

## Research

This item read `nektos/act` at `9ae6f10`, shallow-cloned to `/tmp/act` and not
committed. Act runs a workflow in a container. `cmd/root.go` offers `--bind`,
and `pkg/runner/run_context.go` mounts the host workdir into the container
instead of copying it. `actions/checkout` clones with `go-git` in
`pkg/runner/step_action_remote.go` and `pkg/common/git`. Act is production ready
and the closest match to GitHub. It needs a container runtime, and this desk has
none: no `docker`, `podman`, or `colima`.

On a Mac, a container runs Linux. The checks are POSIX and run on macOS today,
but CI runs Ubuntu, so a container gives CI parity and stops testing the host.

Reasons not to containerize, other than speed:

- the host and the land split. `loom land` runs on the Mac today. If checks run
  in Linux, land must use the same container, or a green check precedes a red
  land on the host.
- a runtime is a new dependency. Choose Docker Desktop's licence or Colima and
  Lima, with disk, memory, and maintenance.
- the spec is private. Act's `actions/checkout` needs a token, and a plain
  container needs the spec copied in.
- `npm ci` needs the registry inside the container.
- image pinning and patching become part of the bar.
- macOS bind mounts are slow, so the container copies the tree in, which also
  matches GitHub.

The decision here accepts those costs, and the container is the environment.

## What to build

- `scripts/checks-container.sh <tree> [spec]` starts a pinned Linux image with
  Node 24, git, python3, and bash. It copies the tree and the spec into the
  container at `/work` and `/spec`, sets `SPEC=/spec`, passes the main
  checkout's `.sanitize` as `SANITIZE_TERMS` when present, runs `npm ci` and
  `./checks` in `/work`, and exits with the result. The default spec is the main
  checkout's `spec/`. No bind mount of the desk.
- `scripts/checks.Dockerfile` pins the image by digest. The script builds it
  when the image is missing.
- `scripts/work-area.sh [ref]` clones the repository outside the desk, clones
  the spec into `spec/`, and runs `checks-container.sh` on that clone. It prints
  the path and removes it after a pass. `--keep` keeps it.
- `.loom/checks` runs `checks-container.sh . <main>/spec`, so land tests the
  merged tree in the same image and the spec travels with it.
- `act -j checks` runs the workflow itself for parity when the operator supplies
  a token that can read the spec.

## Invariants

1. the desk checkout stays untouched: `git status --porcelain` reads the same
   before and after
2. every check runs in Linux, the same family as CI
3. the script pins the image digest, and a missing runtime is a named error
4. no code creates a symlink, and the container copies the tree in

## Definition of done

With a container runtime installed, `./scripts/work-area.sh HEAD` exits 0 on
`main`, prints one path outside the repository, and leaves the desk's
`git status --porcelain` empty. A branch with a failing test makes it exit
non-zero and the output names the test. `loom land` on a green branch runs
`.loom/checks` in the same container and lands it. `act -j checks` gives the
same verdict on the same commit.

## Verification

`./scripts/work-area.sh HEAD` exits 0 and prints the path.
`git status --porcelain` before and after reads empty.
A scratch branch with a failing `test/zzz.test.ts` makes it exit 1 and the log
names `planted red`.
`docker image inspect` shows the pinned digest.
`./scripts/checks-container.sh <clone> <spec>` exits 0, and the same tree with a
failing test exits 1.
`act -j checks` exits with the same status as `./checks`.

## Non-goals

- installing Colima, Docker Desktop, or act. That is an operator step, and the
  script names the missing runtime.
- changing `.github/workflows/checks.yml`
- caching `node_modules` or the image layers between runs
- running the Rust crates in the bar

## Surface delta

new: `scripts/checks-container.sh`, `scripts/checks.Dockerfile`,
`scripts/work-area.sh`, `test/work-area.test.ts`
changed: `.loom/checks`, `.githooks/pre-commit`, `.githooks/pre-push`

## Size

M
