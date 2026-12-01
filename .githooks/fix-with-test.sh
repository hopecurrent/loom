#!/bin/sh
# SPDX-License-Identifier: LicenseRef-Proprietary
# K-fix-with-test (the spec, CODE-STANDARDS.md, section 6): a fix commit carries
# the test that failed before it, in the same commit. Called from a repo's
# .githooks/commit-msg with the message file; refuses a "fix" subject when no
# staged file is a test, unless the scope is "docs". A commit with nothing
# staged (a reword, a merge) is let through.
# The copy kept and tested is the setup repo's githooks/fix-with-test.sh; each
# repo's .githooks holds a copy until the org's tooling repo exists.
subject=$(sed -n '1p' "$1")
case "$subject" in
  fix\(docs\)*) exit 0 ;;
  fix:* | fix\(*\):* | fix\(*\)!:* | fix!:*) ;;
  *) exit 0 ;;
esac
staged=$(git diff --cached --name-only)
[ -z "$staged" ] && exit 0
# A test file: under tests/ or test/, test_*, *_test.*, *.test.* or *.spec.*
tests='(^|/)tests?/|(^|/)test_[^/]*$'
tests="$tests"'|_test\.[a-z]+$|\.(test|spec)\.[a-z]+$'
if printf '%s\n' "$staged" | grep -Eq "$tests"; then
  exit 0
fi
cat >&2 <<MSG
commit-msg: a fix carries the test that failed before it (K-fix-with-test):
  $subject
No staged file is a test. Add the test that fails without this fix, in the
same commit. A fix to a doc takes the scope docs: fix(docs): ...
MSG
exit 1
