#!/usr/bin/env bash
# Run the checks on a tree in a Linux container, the way CI runs them.
#
#   scripts/checks-container.sh <tree> [spec]
#
# The tree and the spec are copied into the container at /work and /spec; nothing
# of the desk is mounted, so the desk is read and never written. In the
# container, `npm ci` and `./checks` run with SPEC=/spec, and the exit status is
# theirs. The main checkout's `.sanitize`, when there is one, goes in as
# SANITIZE_TERMS.
#
# The spec is `spec`, else `$SPEC`, else `<tree>/spec`, else the main checkout's
# `spec/`. It must be a full checkout with `.git`: `./checks` reads
# `main:tools/standards.py` from it.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd -P)"
dockerfile="$here/checks.Dockerfile"

fail() {
  echo "checks-container: $*" >&2
  exit 2
}

[ $# -ge 1 ] && [ $# -le 2 ] || fail "usage: checks-container.sh <tree> [spec]"
[ -d "$1" ] || fail "no tree at $1"
tree="$(cd "$1" && pwd -P)"

# The main checkout, from git's common directory: a worktree's top is deeper.
# A hook hands git GIT_DIR and friends, which name the wrong repository here.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX
# `--git-common-dir` is relative to the directory git ran in, so cd there first.
main="$(cd "$here" && cd "$(git rev-parse --git-common-dir)/.." && pwd -P)"
tree_main="$(cd "$tree" && cd "$(git rev-parse --git-common-dir)/.." 2>/dev/null && pwd -P || true)"

spec=""
for candidate in "${2:-}" "${SPEC:-}" "$tree/spec" "$tree_main/spec" "$main/spec"; do
  if [ -n "$candidate" ] && [ -e "$candidate/.git" ]; then
    spec="$candidate"
    break
  fi
  # An argument that names no checkout is an error, not a reason to look elsewhere.
  if [ "$candidate" = "${2:-}" ] && [ -n "${2:-}" ]; then
    fail "no spec checkout at $2"
  fi
done
[ -n "$spec" ] || fail "no spec checkout: pass one, set SPEC, or put one at $main/spec"
[ -d "$spec/.git" ] || fail "$spec is not a full checkout: its .git is not a directory"
spec="$(cd "$spec" && pwd -P)"

# The runtime. Installing one is the operator's step; this names what is missing.
command -v docker >/dev/null 2>&1 ||
  fail "no container runtime: docker is not installed (install Colima or Docker Desktop)"
docker info >/dev/null 2>&1 ||
  fail "the container runtime is not running (start Colima or Docker Desktop)"

# The image is built when it is missing. Its tag carries the Dockerfile's hash,
# so a changed Dockerfile is a new image, and the base digest is in the file.
sum="$(shasum -a 256 "$dockerfile" | cut -c1-12)"
image="loom-checks:$sum"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  echo "checks-container: building $image" >&2
  docker build --quiet --tag "$image" --file "$dockerfile" "$here" >/dev/null ||
    fail "the image did not build"
fi

# The terms the desk must not publish: the main checkout's `.sanitize`, as the
# comma list `no-secrets.sh` reads. They go in by name, so they are in no argv.
terms="${SANITIZE_TERMS:-}"
if [ -f "$main/.sanitize" ]; then
  from_file="$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^#/d' -e '/^$/d' "$main/.sanitize" | paste -sd, -)"
  terms="${terms:+$terms,}$from_file"
fi
export SANITIZE_TERMS="$terms"

cid="$(docker create --env SPEC=/spec --env SANITIZE_TERMS --env CI=true "$image" bash -ec '
  git config --global --add safe.directory "*"
  chown -R 0:0 /work /spec
  cd /work
  # A tree without history is committed once, so git has a tree to read.
  if [ ! -e .git ]; then
    git init -q -b main
    git add -A
    git -c user.name=checks -c user.email=checks@localhost commit -q -m "the tree under test"
  fi
  # The standards check asks that a clone has turned its hooks on. The copy in
  # here is that clone, so it does.
  git config core.hooksPath .githooks
  npm ci
  ./checks
')"
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT

# The files a clone of this tree would hold plus what is not yet added: tracked
# and untracked, minus the ignored and minus what the tree deleted. `.git` goes
# too when the tree has its own, so the history is the same as CI's.
copy_tree() {
  {
    git -C "$tree" ls-files -z --cached --others --exclude-standard |
      while IFS= read -r -d '' file; do
        if [ -e "$tree/$file" ] || [ -L "$tree/$file" ]; then printf '%s\0' "$file"; fi
      done
    if [ -d "$tree/.git" ]; then printf '.git\0'; fi
  } | COPYFILE_DISABLE=1 tar --no-xattrs -C "$tree" --null -T - -cf -
}
copy_tree | docker cp - "$cid:/work"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$spec" -cf - . | docker cp - "$cid:/spec"

docker start --attach "$cid"
