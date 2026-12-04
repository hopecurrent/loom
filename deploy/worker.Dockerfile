# One worker's runtime: Node, git, and pi. Nothing of the owner's is in here.
#
# The image holds no extensions and no MCP configuration: a worker runs only
# what the run needs, and the desk's `~/.pi/agent` reaches it nowhere. Pi is
# installed from its published package at a pinned version, and the base is
# pinned by digest, so the same Dockerfile builds the same runtime tomorrow.
#
#   docker build -f deploy/worker.Dockerfile -t loom-worker .
FROM node:24-bookworm@sha256:cc20f01f0ea153efb1ec65804424f45637920784bba93874171d228c386fcb5f

# Pi's published version, pinned. Bump it on purpose, in its own commit.
ARG PI_VERSION=1.8.0

RUN apt-get update && apt-get install -y --no-install-recommends \
        git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g --no-audit --no-fund "@mariozechner/pi@${PI_VERSION}" \
    && npm cache clean --force

# The worker's own directories, empty: the deployment mounts the worktree, the
# bare clone, the auth and settings files, the spec and AGENT-RULES.md over them
# at run time, and each mount is named by the agent script.
RUN mkdir -p /srv/work /srv/repos /srv/log /opt/loom
WORKDIR /srv/work

ENV PI_OFFLINE=1 \
    LOOM_USAGE_FILE=/srv/log/usage.jsonl

ENTRYPOINT ["pi"]
