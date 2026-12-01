#!/bin/sh
# SPDX-License-Identifier: LicenseRef-Proprietary
# The org's checks on what a commit stages, made on the desk instead of the git
# server: LICENSE and CODE_OF_CONDUCT.md at the repo's top
# (G-license-files), the SPDX line in each staged code file (G-spdx), and no
# banned word in a staged text file. Called from a repo's .githooks/commit-msg.
# A commit with nothing staged (a reword, a merge) is let through.
# The copy kept and tested is the setup repo's githooks/staged-checks.sh.
staged=$(git diff --cached --name-only --diff-filter=ACMR)
[ -z "$staged" ] && exit 0
top=$(git rev-parse --show-toplevel)
fail=0

for f in LICENSE CODE_OF_CONDUCT.md; do
  if [ ! -f "$top/$f" ]; then
    printf 'commit-msg: %s must be at the repo top (G-license-files)\n' "$f" >&2
    fail=1
  fi
done

# A code file carries the SPDX line in its first 2000 characters; a generated
# declaration file (*.d.ts) does not.
no_spdx=$(printf '%s\n' "$staged" | grep -E '\.(py|js|ts|go|rs)$' \
  | grep -v '\.d\.ts$' | while IFS= read -r f; do
  git show ":$f" | head -c 2000 | grep -q 'SPDX-License-Identifier:' \
    || printf '%s\n' "$f"
done)
if [ -n "$no_spdx" ]; then
  printf '%s\n' "$no_spdx" | sed 's/^/commit-msg: no SPDX line (G-spdx): /' >&2
  fail=1
fi

# The banned words, spelled so this file does not hold them.
banned='(^|[^a-z])ret[a]rd(ed)?([^a-z]|$)'
text='\.(md|txt|rst|adoc|html|js|ts|tsx|jsx|py|go|rs|java|rb|sh'
text="$text"'|json|ya?ml|toml)$'
hits=$(printf '%s\n' "$staged" | grep -E "$text" | while IFS= read -r f; do
  git show ":$f" | grep -Eiq "$banned" && printf '%s\n' "$f"
done)
if [ -n "$hits" ]; then
  printf '%s\n' "$hits" | sed 's/^/commit-msg: a banned word in: /' >&2
  fail=1
fi
exit $fail
