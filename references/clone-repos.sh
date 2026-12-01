#!/usr/bin/env bash
# Shallow-clone the reference implementations into .repos/ (gitignored).
# The manifest in references/repos.md is the source of truth; this script is
# how a worker gets the code locally without guessing.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .repos
clone() {
  local name="$1" url="$2"
  if [ -d ".repos/$name/.git" ]; then echo "= $name"; return; fi
  git clone --depth 1 --single-branch --quiet "$url" ".repos/$name"
  printf '%-24s %s\n' "$name" "$(git -C ".repos/$name" rev-parse --short HEAD)"
}
clone sandbox-sdk        https://github.com/cloudflare/sandbox-sdk
clone containers         https://github.com/cloudflare/containers
clone do-template        https://github.com/cloudflare/durable-objects-template
clone agents-starter     https://github.com/cloudflare/agents-starter
clone bors-ng            https://github.com/bors-ng/bors-ng
clone sccache            https://github.com/mozilla/sccache
clone cargo-mutants      https://github.com/sourcefrog/cargo-mutants
clone stateright         https://github.com/stateright/stateright
echo "done"
