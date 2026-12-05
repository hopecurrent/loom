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

## The agent script

The runner starts one command per job, named in `AGENT_CMD`, and hands it three
arguments: the worktree, the task file, and the log file. `deploy/agent-pi.sh`
is that command for the pi agent:

```sh
AGENT_CMD=/srv/loom/deploy/agent-pi.sh
```

It names no path of its own. Everything it reads comes from an argument or a setting.
The machine that runs it provides the isolation (`specs/03-isolation.md`,
`ISO-agent-script`).

| setting | meaning | when absent |
|---|---|---|
| `LOOM_MODEL` | the model for the run | exit 2, naming the setting |
| `LOOM_THINKING` | the thinking level | `off` |
| `LOOM_AGENT_DIR` | the directory that holds `auth.json` and `settings.json` | exit 2, naming the setting |
| `LOOM_AGENT_RULES` | the rules file given to the agent | exit 2, naming the setting |
| `LOOM_PI_BIN` | the pi program | `pi` |
| `LOOM_USAGE_FILE` | where the usage lines go | `/dev/null`; the runner sets it |

`deploy/agent-settings.json` is the `settings.json` a worker's agent directory
holds. It names a provider, a default model and a theme, and it holds no
secret: `auth.json`, beside it, holds the credential and is never printed.

```sh
install -D -m 0600 /dev/null /srv/agent/auth.json   # the provider's key, by hand
install -D -m 0644 deploy/agent-settings.json /srv/agent/settings.json
```

The script builds the prompt from four sentences and the task's text, changes
to the worktree and sets `core.hooksPath` to `.githooks`, then runs pi in print
mode with its JSON output. The script appends each assistant reply's text to the log,
and its usage to the usage file, before it reads the next line. A run that
stops part way keeps what it has spent. The agent's error output goes to the log. A
`SIGTERM` or `SIGINT` reaches the script, the script passes it to the agent,
and the script exits when the agent has.

## One job on a GitHub runner

`deploy/github/loom-job.yml` is a complete workflow that runs one job on
GitHub's machine instead of this box. It starts only by hand, with
`workflow_dispatch` and five inputs: `job`, `base`, `task`, `model` and
`thinking`. A run is named `loom <job>`, runs on `ubuntu-latest` for at most
30 minutes, and holds `contents: write` and nothing else.

The steps, in order: check this repository out at `base` with
`persist-credentials: false`; check `hopecurrent/spec` out into `spec`; set up
Node 24, `npm ci`, and install the pi agent at the version
`deploy/worker.Dockerfile` pins; write the agent's `auth.json` and
`settings.json` into `$RUNNER_TEMP/agent`; set the author to
`flax <flax@bots.noreply.github.com>`, create `job/<job>` at `base`, and run
`deploy/agent-pi.sh . <task> $RUNNER_TEMP/agent.log` with `LOOM_MODEL`,
`LOOM_THINKING`, `LOOM_AGENT_DIR`, `LOOM_AGENT_RULES` and `LOOM_USAGE_FILE` set;
push `job/<job>`; and upload `usage.jsonl` and `agent.log` as one artifact named
`loom-<job>`. The workflow's result is the agent's step's result; the artifact
is uploaded whether the run succeeded or not.

The agent's step holds no token for this repository: the checkout keeps no
credential, and only the push step uses the workflow's token, which names
`job/<job>` and nothing else (`specs/03-isolation.md`, `ISO-github-job`).

### The secret

The run needs one secret, `LOOM_AGENT_AUTH`: the provider's credential, the
content of the `auth.json` that `deploy/agent-pi.sh` reads. Set it on the
repository, before the first run:

```sh
gh secret set LOOM_AGENT_AUTH < auth.json
```

The step that writes it passes it through an environment variable and writes
it with `printf` at mode 600, so it never stands on a command line and never
reaches the log. `LOOM_AGENT_AUTH` is an agent credential, not a repository
credential: nothing in this workflow can write `main` with it.

### The copy

The file lives under `deploy/` because loom's gate refuses a branch that changes
`.github/workflows/`: a candidate that can add a workflow can write `main`. A
person copies it in, on a commit made outside the gate:

```sh
mkdir -p .github/workflows
cp deploy/github/loom-job.yml .github/workflows/loom-job.yml
```

**Before that copy, `main` must be a protected branch.** The workflow's one
token can write any branch that has no protection, and `ISO-nomain` is what the
protection supplies. Protect `main`, require a pull request and the `checks`
workflow, then copy the file.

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
