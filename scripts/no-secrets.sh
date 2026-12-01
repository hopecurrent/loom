#!/usr/bin/env bash
# The publication gate for the tracked tree.
#
# Two sets of things must not be published:
#
#  - fixed shapes: a private key, a provider token, a credential assignment,
#    and a tracked .env or key file;
#  - terms: every line of `.sanitize` and of `SANITIZE_TERMS`, matched literally
#    and without case. The terms are never committed, so this gate can name what
#    must not be published without publishing it.
#
# A finding names the file and the line, never the matched text: a secret in a
# log is still a published secret.
set -euo pipefail

root="${1:-.}"
cd "$root"

# A hook hands git GIT_DIR and friends. They point at the repository that ran the
# hook, not at the tree named by the argument, so clear them before every read.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX \
  GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE GIT_QUARANTINE_PATH

fail=0
list="$(mktemp -t loom-files.XXXXXX)"
terms="$(mktemp -t loom-terms.XXXXXX)"
trap 'rm -f "$list" "$terms"' EXIT

# The fixed shapes. `git grep -I` skips binary files; only tracked files are read.
secret='-----BEGIN ([A-Z0-9]+ )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}'
assignment='(^|[^A-Za-z0-9_])([A-Z0-9_]*(_KEY|_TOKEN|_SECRET|_PASSWORD))[[:space:]]*=[[:space:]]*[A-Za-z0-9/+_-]{8,}'

locations() {
  cut -d: -f1,2
}

if found=$(git grep -nI -E -e "$secret" -- 2>/dev/null); then
  printf '%s\n' "$found" | locations | sed 's/$/: a key or token is in the tree/' >&2
  fail=1
fi

if found=$(git grep -nI -E -e "$assignment" -- 2>/dev/null); then
  printf '%s\n' "$found" | locations | sed 's/$/: a credential is assigned in the tree/' >&2
  fail=1
fi

# A tracked environment or key file is a leak whatever it holds.
git ls-files >"$list"
while IFS= read -r file; do
  case "$file" in
    .env | */.env | .env.* | */.env.* | *.pem | *.key | *.p12 | *.pfx)
      printf '%s: a key or .env file is tracked\n' "$file" >&2
      fail=1
      ;;
  esac
done <"$list"

# The terms this desk must not publish: an explicit file, `.sanitize` in the
# tree, and `SANITIZE_TERMS`. A lander's scratch tree has no `.sanitize`, so the
# caller names the checkout's file as the second argument.
if [ -n "${2:-}" ] && [ -f "${2:-}" ]; then
  sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^#/d' -e '/^$/d' "$2" >>"$terms"
elif [ -f .sanitize ]; then
  sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^#/d' -e '/^$/d' .sanitize >>"$terms"
fi
if [ -n "${SANITIZE_TERMS:-}" ]; then
  printf '%s\n' "$SANITIZE_TERMS" |
    tr ',' '\n' |
    sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' >>"$terms"
fi
if [ -s "$terms" ]; then
  if found=$(git grep -nI -i -F -f "$terms" -- 2>/dev/null); then
    printf '%s\n' "$found" | locations | sed 's/$/: a term that must not be published/' >&2
    fail=1
  fi
fi

if [ "$fail" -ne 0 ]; then
  printf 'no-secrets: do not publish this tree\n' >&2
  exit 1
fi
printf 'no-secrets: clean\n'
