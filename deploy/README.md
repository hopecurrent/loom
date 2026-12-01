# Deploying the fleet

**Rust era.** These units build and run the Rust loom (`cargo build`,
`serve`, the Rust worker image). The TypeScript command line replaces them lane
by lane; until 0006 lands, treat this directory as the previous deployment, not
instructions.

One deployment among several. Loom itself needs Node and a git remote; this
file describes the single-box layout, which is the cheapest and the least
elastic.

One box. Four things on it: the broker, the reaper timer, a bare clone per
repository, and N worker containers.

```
/var/lib/loom/loom.db            broker state
/srv/repos/<slug>.git            bare clone, the source of every worktree
/srv/work/<job-id>               one worktree per running job
/srv/work/<job-id>.target        one CARGO_TARGET_DIR per running job
/srv/log/<job-id>.log            one log per running job
```

## Provision the box

Run once, as root, from the loom checkout:

```sh
deploy/provision.sh
```

It installs the Rust toolchain, Docker, the target libraries, builds and installs
`/usr/local/bin/loom`, creates the `loom` user and `/var/lib/loom`, `/srv/repos`,
`/srv/work`, `/srv/log`, and starts the units. SSH access and any credential
helper are site-specific; they are not in this repository.

## Broker

```sh
install -D loom.service /etc/systemd/system/loom.service
install -D loom-reap.service /etc/systemd/system/loom-reap.service
install -D loom-reap.timer   /etc/systemd/system/loom-reap.timer
systemctl daemon-reload
systemctl enable --now loom loom-reap.timer
```

The reaper is not optional. Without it a dead worker's job stays `leased`
forever and the queue drains to a stop while looking healthy.

## Bare clone

```sh
git clone --bare <your-remote>/<repo>.git /srv/repos/thread-flow.git
git -C /srv/repos/thread-flow.git config remote.origin.fetch '+refs/heads/*:refs/heads/*'
```

Fetch on a timer so `base` names a commit the box actually has. Workers never
fetch from the remote themselves: one fetcher, many readers.

## Cache

`sccache` with one bucket, shared by the workers and by the developer's laptop.
Put the environment in `sccache.env`; systemd and the container both read it.

Do not put `SCCACHE_DIR` on a shared volume between workers. The bucket is the
shared thing; the local directory is per worker.

## Workers

```sh
docker build -f worker.Dockerfile -t loom-worker .
docker run --rm --network host \
  --cpus 4 --memory 16g \
  -v /srv:/srv -v /var/lib/loom:/var/lib/loom:ro \
  --env-file sccache.env \
  -e LOOM_URL=http://127.0.0.1:8787 \
  -e WORKER_ID=w1 \
  loom-worker /opt/loom/run-job.sh
```

Run N of them. N is chosen by memory and disk, not by core count: a Rust link
holds a lot of RSS, and each worktree holds a full target directory.

Pin `CARGO_BUILD_JOBS` per worker so N workers do not each spawn 2N jobs.
Roughly `cores / N`.

## Capacity, honestly

| resource | rule of thumb |
|---|---|
| cores | `N × (4–6)` |
| memory | `N × (8–16 GB)` for a mid-sized Rust workspace |
| disk | `N × (target dir, often 5–20 GB)` plus the object store |

Measure the target directory of the real repository before sizing anything.
Disk is the limit that surprises people, not CPU.
