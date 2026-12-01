#!/bin/sh
# SPDX-License-Identifier: LicenseRef-Proprietary
# Every commit's author and committer is an address this repository has cleared
# for publication, or the history does not publish.
#
# The list is the spec's `publication-allow`, one line per address, kept by the
# owner: no form and no pattern passes on its own, and a repository cannot add to
# the list that judges it. The first argument names the file.
#
# It runs on the whole history because GitHub creates the merge commit itself and
# signs it; a check on what a branch carries cannot see a commit that does not
# exist until the merge.
set -eu

allow="${1:-}"
if [ -z "$allow" ] || [ ! -f "$allow" ]; then
    echo "name the spec's publication-allow: no list, no publication" >&2
    exit 1
fi

bad=$(git log --format='%ae%n%ce' | sort -u | while IFS= read -r email; do
    [ -n "$email" ] || continue
    grep -qxF -- "$email" "$allow" || printf '%s\n' "$email"
done)

if [ -n "$bad" ]; then
    printf 'not an address cleared for publication:\n' >&2
    printf '%s\n' "$bad" >&2
    printf 'a person who means to publish under it adds it to .publication-allow\n' >&2
    exit 1
fi
