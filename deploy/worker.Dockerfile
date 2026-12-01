# One worker. A toolchain, a cache, and a shim. No agent runtime of its own.
FROM rust:1.85-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
        git curl jq ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Pin the toolchain and the cache tool so every worker is identical.
RUN rustup component add clippy rustfmt \
    && cargo install sccache --locked \
    && cargo install cargo-nextest --locked

COPY run-job.sh /opt/loom/run-job.sh
RUN chmod +x /opt/loom/run-job.sh

ENV CARGO_INCREMENTAL=0 \
    RUSTC_WRAPPER=sccache \
    CARGO_BUILD_JOBS=4

WORKDIR /srv/work
ENTRYPOINT ["/opt/loom/run-job.sh"]
