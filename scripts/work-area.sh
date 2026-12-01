#!/usr/bin/env bash
# Run the checks on a fresh clone, outside the desk, in a Linux container.
#
#   scripts/work-area.sh [--keep] [ref]
#
# Clones this repository to a temporary directory, checks out `ref` (default
# HEAD), clones the spec's `main` into `spec/` there, and runs
# `checks-container.sh` on that clone. The path is the one line on stdout; the
# checks' output goes to stderr. The clone is removed after a pass; `--keep` keeps
# it, and a failure always does, so the failure can be read where it happened.
# The desk is only read: its `git status` is the same before and after.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd -P)"
keep=0
ref=HEAD
for arg in "$@"; do
  case "$arg" in
    --keep) keep=1 ;;
    -*) echo "work-area: unknown option $arg" >&2; exit 2 ;;
    *) ref="$arg" ;;
  esac
done

# A hook hands git GIT_DIR and friends, which name the desk, not the clone.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX
repo="$(git -C "$here" rev-parse --show-toplevel)"
# `--git-common-dir` is relative to the directory git ran in, so cd there first.
main="$(cd "$here" && cd "$(git rev-parse --git-common-dir)/.." && pwd -P)"
spec_source="${SPEC:-$main/spec}"
[ -d "$spec_source/.git" ] || { echo "work-area: no spec checkout at $spec_source" >&2; exit 2; }
sha="$(git -C "$repo" rev-parse --verify --quiet "$ref^{commit}")" ||
  { echo "work-area: no commit named $ref" >&2; exit 2; }

area="$(mktemp -d "${TMPDIR:-/tmp}/loom-work-area.XXXXXX")"
clone="$area/loom"
git clone --quiet --no-checkout "$repo" "$clone"
git -C "$clone" checkout --quiet --detach "$sha"
git clone --quiet --branch main "$spec_source" "$clone/spec"
printf '%s\n' "$clone"

if "$here/checks-container.sh" "$clone" "$clone/spec" >&2; then
  [ "$keep" -eq 1 ] || rm -rf "$area"
else
  status=$?
  echo "work-area: the checks failed on $sha; the clone is kept at $clone" >&2
  exit "$status"
fi
