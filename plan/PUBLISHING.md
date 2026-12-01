# Publishing

Status: 2026-11-29.

The vendor pages under `references/` belong to their publishers, so the tracked
tree does not hold them. They stay on the desk, ignored by git
(`references/*.txt`), and `references/INDEX.md` maps each file to the URL it came
from. Every citation in `research/` and `plan/` names that URL instead of the
local file. A stranger who clones the tree sees an index and the list of
repositories in `references/repos.md`, and can follow each citation to its source.

The index gives a URL for every page that research cites, so no page has
"source not recorded".
