# The image the checks run in: Linux, the family CI runs (ubuntu-latest), with
# Node 24, git, python3, and bash. The base is pinned by digest, so the bar
# does not move when the tag does; bump the digest on purpose, in its own commit.
FROM node:24-bookworm@sha256:cc20f01f0ea153efb1ec65804424f45637920784bba93874171d228c386fcb5f

# The tree and the spec are copied in, never mounted from the desk.
RUN mkdir -p /work /spec
WORKDIR /work
