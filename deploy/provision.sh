#!/usr/bin/env bash
# Provision the Linux box for loom. Run as root, from the loom checkout.
#
#   deploy/provision.sh
#
# Installs the toolchain and Docker, builds and installs loom, creates the
# loom user and directories. SSH access and any credential helper are
# site-specific and deliberately not part of this repository.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
export PATH="$HOME/.cargo/bin:/usr/local/bin:$PATH"

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y \
  build-essential pkg-config libssl-dev libgtk-3-dev libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf curl git unzip jq sqlite3 \
  python3 docker.io

if ! command -v cargo >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  . "$HOME/.cargo/env"
fi
cargo install --locked cargo-nextest cargo-mutants cargo-llvm-cov sccache || true

# SSH access is site-specific: put your build key in /root/.ssh/authorized_keys
# yourself, or provision it from your own ops repository. It is not shipped here.

# The user and the directories the unit and the workers use.
id loom >/dev/null 2>&1 || useradd --system --home /var/lib/loom --shell /usr/sbin/nologin loom
install -d -o loom -g loom /var/lib/loom /srv/repos /srv/work /srv/log

# Build and install loom.
( cd "$ROOT" && cargo build --release )
install -m 755 "$ROOT/target/release/loom" /usr/local/bin/loom

# The units.
install -D "$HERE/loom.service" /etc/systemd/system/loom.service
install -D "$HERE/loom-reap.service" /etc/systemd/system/loom-reap.service
install -D "$HERE/loom-reap.timer" /etc/systemd/system/loom-reap.timer
systemctl daemon-reload
systemctl enable --now loom loom-reap.timer

# The worker image.
docker build -f "$HERE/worker.Dockerfile" -t loom-worker "$HERE"

echo
echo "provisioned. next: the bare clone, .loom/bar, and the workers — see deploy/README.md."
