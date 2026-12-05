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

## Timer

The TypeScript weaver is one command per pass, `loom weaver tick --repo=NAME`,
and a timer outside loom calls it. `deploy/loom-tick.plist` is the reference
launchd job on the desk: one tick a minute, started at load, with
`var/loom.env` as its environment file. It sets `LOOM_HOME` and
`LOOM_PROJECT`, and it runs `$LOOM_HOME/bin/loom weaver tick --repo=$LOOM_PROJECT`.
The environment file holds `SPEC`, `LOOM_SPEC_DIR`, the caps
(`LOOM_DAY_CAP_USD`, `LOOM_RUN_CAP_USD`), the allowed models
(`LOOM_MODELS_ALLOWED`), the agent command (`LOOM_AGENT_BIN`) and the clone's
paths; `GETTING-STARTED.md` lists them and shows how to load the job.

On a server the same pass is one cron line, and no unit of ours:

    * * * * * set -a; . /srv/loom.env; set +a; cd /srv/loom && ./bin/loom weaver tick --repo="$LOOM_PROJECT" >>/srv/log/tick.log 2>&1

The tick takes a lock per target and exits 0 when it is held, so a busy tick
is skipped rather than overlapping the next. The timer never starts a worker.

## Bare clone

```sh
git clone --bare <your-remote>/<repo>.git /srv/repos/thread-flow.git
```

The clone takes git's default fetch setting and needs no other. Each pass, and
each `loom approve`, updates the clone's `main` from the remote's with one fetch
that names `main` alone, so `base` names a commit the box has. A clone whose
`main` has a commit the remote lacks stops the pass with exit status 1, naming
both commits. Workers never branch from the remote themselves: one fetcher,
many readers.

## Cache

`sccache` with one bucket, shared by the workers and by the developer's laptop.
Put the environment in `sccache.env`; systemd and the container both read it.

Do not put `SCCACHE_DIR` on a shared volume between workers. The bucket is the
shared thing; the local directory is per worker.

## Running a job on GitHub

`deploy/agent-github.sh TREE TASK LOG` is an agent command like `agent.sh` and
`agent-container.sh`: the runner hands it a worktree, a task, and a log, and it
runs one job. It runs it on a GitHub runner instead of on the box. The loom
worker still claims the job, holds its lease, and reports the result; this
script is the adapter, and `ISO-github-agent` in `specs/03-isolation.md` is the
rule it keeps.

It reads the worktree's current commit as the base, dispatches the workflow
with the five inputs it takes, finds the run named `loom <job id>`, and waits
for it to end. It then brings back the artifact `loom-<job id>`: the usage lines
to the usage file and the agent's log text to the log file. A run that
succeeded pushed `job/<job id>`, and the script fast-forwards the worktree's
branch to that commit. A run that ended any other way exits 1 with the
conclusion and the run's URL. A `SIGTERM` or `SIGINT` cancels the run, brings
back what it left, and exits 143.

| setting | meaning | when absent |
|---|---|---|
| `LOOM_JOB_ID` | the job's id | exit 2 |
| `LOOM_MODEL` | the model for the run | exit 2 |
| `LOOM_THINKING` | the thinking level | `off` |
| `LOOM_GH_BIN` | the GitHub command line program | `gh` |
| `LOOM_GH_WORKFLOW` | the workflow's filename | `loom-job.yml` |
| `LOOM_GH_POLL_SECONDS` | the wait between two status requests | `20` |
| `LOOM_GH_RUN_WAIT_SECONDS` | the wait for the run to appear | `60` |
| `LOOM_USAGE_FILE` | where the usage lines go | `/dev/null` |

Every `gh` command runs inside the worktree, so `gh` uses the worktree's
repository without being told which one.

What it needs:

- **The `gh` program, signed in** as whoever may dispatch the workflow and read
  the run. `gh auth login` once on the box does it; the worker's home is not the
  desk's, so sign in where the worker runs.
- **The workflow in `.github/workflows/` on GitHub.** `deploy/github/loom-job.yml`
  is the file; a person copies it into the target repository after it lands, and
  that copy is made by hand, outside the gate.
- **`main` protected**, because the workflow's token can write to any branch
  that is not (`ISO-nomain`).

Usage lines arrive when the run ends, so loom's limit for one run cannot stop a
run on GitHub part way. The workflow's 30-minute limit and the provider's limit
on the key bound the cost.

## The worker image

The image holds the runtime a run needs: Node 24, git, and pi at the version
`deploy/worker.Dockerfile` pins. It holds no extensions and no MCP
configuration, and it copies nothing from the desk. The base is pinned by
digest, so the same Dockerfile builds the same runtime tomorrow; a tag is not a
version, because the tag moves when its makers publish.

Build it from the checkout:

```sh
docker build -f deploy/worker.Dockerfile -t loom-worker .
```

The pi version is the file's `ARG PI_VERSION`; bump it there, in its own
commit, and build again. The base's digest is the `@sha256:` in the file's
`FROM` line; bump that the same way when the base needs a fix.

Read the digest of what you built and record it where the deployment keeps its
pins:

```sh
docker image inspect --format '{{index .RepoDigests 0}}' loom-worker
# loom-worker@sha256:…
```

A digest names one image, not one tag: the deployment runs the image by
digest, so a rebuild under the same tag does not slip into a run. Record the
digest beside the commit that built the Dockerfile, and change both together.

## Workers

```sh
docker build -f deploy/worker.Dockerfile -t loom-worker .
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
