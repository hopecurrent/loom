# Getting started

Loom needs Node 24 and git. Run it from the checkout; nothing goes on the PATH.

## Install and check

    npm ci
    ./checks                 # node --test, eslint, tsc
    ./bin/loom version       # loom 0.1.1

## Use the broker

The broker works today. Drive a job by hand:

    ./bin/loom enqueue --id=j1 --repo=app --task=README.md
    ./bin/loom claim --worker=w1      # prints the fence
    ./bin/loom hold j1 --fence=1
    ./bin/loom done j1 --fence=1
    ./bin/loom leases                 # who holds what
    ./bin/loom events                 # the record
    ./bin/loom reap                   # take back an expired lease

The store is `var/loom.db`, created in the checkout.

## An agent script

Loom never learns what the agent is. A worker runs one command and reads the
result, and that command is the deployment's: it starts the harness, feeds it
the brief, and reports what the run cost to `$LOOM_USAGE_FILE`, one JSON line
per reply. `deploy/agent.sh` is the reference script. Copy it and change the
part that is yours:

    cp deploy/agent.sh /opt/loom/agent.sh

It runs whatever `LOOM_AGENT_BIN` names, reads that agent's output one line at
a time, and appends each reply's usage line the moment the reply arrives. The
line is on disk before the next one is read, so a run that is stopped mid-way
still says what it spent. A script that writes the usage only after the agent
has ended by itself says a stopped run cost nothing.

## An agent in a container

The agent script a deployment runs today, `var/agent.sh`, starts pi on the desk
under `sandbox-exec`, and its agent directory reaches the owner's own
`~/.pi/agent`. `deploy/agent-container.sh` is the script that runs the agent in
a container instead, with five mounts and no others: the worktree read-write,
the bare clone read-write, the worker's `auth.json` and `settings.json`
read-only, the spec read-only, and `AGENT-RULES.md` read-only. The desk's home,
`~/.pi`, and every other repository reach it nowhere. The image is
`deploy/worker.Dockerfile`: Node 24, git, and pi at the version the file pins,
and nothing copied from the desk.

A container runtime that holds a Linux kernel: Colima on macOS. Start it and
give it room, because a run holds a worktree and a build in it, and a Colima
with the default memory stops a run that a desk would finish.

    colima start --cpu 4 --memory 8
    docker info >/dev/null && echo running

Build the image from the checkout:

    docker build -f deploy/worker.Dockerfile -t loom-worker .

Record the digest of what was built, as `REPOSITORY@sha256:<64 lowercase hex>`,
where the deployment keeps its pins. The agent script refuses a tag, because a
tag moves and a run must be the image the deployment chose:

    docker image inspect --format '{{index .RepoDigests 0}}' loom-worker
    # loom-worker@sha256:…

A rebuild under the same tag gets a new digest. Change the pin and the
Dockerfile together, so the deployment and the image that built it are one
commit.

Point the deployment at the script and the image. These are the settings
`deploy/agent-container.sh` reads, and the ones a run needs on top of the
worker's own:

    AGENT_CMD=/srv/loom/deploy/agent-container.sh
    LOOM_WORKER_IMAGE=loom-worker@sha256:…   # the digest recorded above
    LOOM_AGENT_DIR=/srv/loom/var/agent       # the worker's auth.json and settings.json
    LOOM_SPEC_DIR=/path/to/spec              # the spec checkout, read-only in the run
    LOOM_AGENT_RULES=/path/to/AGENT-RULES.md # read-only in the run
    LOOM_AGENT_BIN=pi                        # the agent, inside the image

The runner keeps the rest of the environment away from a run, and the script
keeps away the rest of the desk's: the model, the thinking level, the git
identity and the usage file's path are the only variables the container gets.
A stop reaches the container: the runner sends `SIGTERM` to the run's process
group, the script turns it into `docker stop loom-<job id>`, and `SIGKILL`
follows the grace if the container is still there.

The secret stays out of the tree. `auth.json` holds the worker's own key, and
`loom worker check` refuses one that is the owner's, or an OAuth token that
would bill the owner's account.

### One real run, on the desk

`test/container-smoke.test.ts` runs one job through `bin/loom-worker` and the
container script: a clone of this checkout with a fake brief that asks for one
commit, and a job enqueued on it for `bin/loom-worker` to claim. It costs one
model call, so it is skipped unless it is asked for, and it is not part of
`./checks`.

    LOOM_CONTAINER_SMOKE=1 \
    LOOM_WORKER_IMAGE=loom-worker@sha256:… \
    LOOM_SPEC_DIR=/path/to/spec \
    LOOM_AGENT_RULES=/path/to/AGENT-RULES.md \
    node --test test/container-smoke.test.ts

It asserts that the job's branch holds a commit the base does not, and that
`docker ps -a` shows no `loom-` container afterwards. `LOOM_AGENT_DIR`
defaults to `var/agent`, and `LOOM_SMOKE_MODEL` names the model the run uses.
The worker's store, worktree and log are under a temporary directory the case
removes at the end, and a failing case prints the run's log.

## A checkout the lander pushes to

`loom land` merges `main` into a branch, runs the checks, and pushes the
result to `main` on the remote. When that remote is a working checkout with
`main` checked out rather than a bare repository, git refuses the push by
default, because the push would move `main` ahead of the files in the
tree.

Set the checkout to take the push and move its working tree with it:

    git -C ~/hopecurrent/loom config receive.denyCurrentBranch updateInstead

With `updateInstead` the push lands, `main` moves, and the files in the tree
are the ones the checks saw. Without it the land is refused as
`push-refused`, and nothing moves. The setting lives in the checkout's own
config, not in the tree, so it is set once per checkout and never committed.

## A timer that calls the tick

A weaver is one long command that polls a batch and exits, so nothing it
holds survives a crash. Loom instead keeps all state in the stores and runs a
single pass, `loom weaver tick --repo=NAME`, that a timer outside loom calls.
One pass reads the state, makes each change that is due, and exits; the next
pass continues where this one stopped. `deploy/loom-tick.plist` is the
reference launchd job: one tick a minute, started at load, with the
deployment's environment file.

The environment file holds the settings a tick needs. It is not in the tree,
because it names this box's paths. `deploy/agent.sh` says what the agent
settings mean; the ones a tick reads are:

    SPEC=/path/to/spec          # the spec checkout the checks read
    LOOM_SPEC_DIR=/path/to/spec # where a run mounts it, read-only
    LOOM_PROJECT=<name>         # the target repo; also `--repo=`
    LOOM_DAY_CAP_USD=50         # the most all runs may cost in one UTC day
    LOOM_RUN_CAP_USD=10         # the most one run may cost
    LOOM_MODELS_ALLOWED=claude-sonnet-5.5,claude-opus-5
    LOOM_AGENT_BIN=/opt/loom/agent.sh
    LOOM_RUN_TIMEOUT_MS=3600000

A tick, and `loom approve`, update the clone's `main` from the remote before
reading it, with one fetch that names `main` alone. Nothing has to be set for
that: the fetch ignores the clone's fetch configuration and prunes nothing, so
a `job/` branch a worker is still running stays where it is. When the clone's
`main` holds a commit the remote does not, the pass stops with exit status 1 and
names both commits; make the clone agree with the remote before the next pass.

Load the job from the checkout, once per login. The file holds `@LOOM_HOME@`
where a path belongs, and the `sed` line writes the installed copy with this
checkout's own path:

    mkdir -p var/log
    sed "s|@LOOM_HOME@|$PWD|g" deploy/loom-tick.plist \
      > ~/Library/LaunchAgents/com.hopecurrent.loom-tick.plist
    launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.hopecurrent.loom-tick.plist
    launchctl print gui/$(id -u)/com.hopecurrent.loom-tick   # what the timer sees

It runs once at load and then every 60 seconds, and it appends to `var/log/tick.log`.
The job names `LOOM_HOME` and `LOOM_PROJECT` in its environment, and its command
reads `$LOOM_HOME/var/loom.env` itself: launchd has no key for an environment
file. Change the label and `LOOM_PROJECT` inside the copy where yours differ.
Unload it with:

    launchctl bootout gui/$(id -u)/com.hopecurrent.loom-tick

On a server the same pass is one cron line:

    * * * * * set -a; . /srv/loom.env; set +a; cd /srv/loom && ./bin/loom weaver tick --repo="$LOOM_PROJECT" >>/srv/log/tick.log 2>&1

The tick takes a lock per target, so a pass that runs long makes the next one
exit 0 rather than overlap. Neither the timer nor the tick starts a worker: a
worker is its own program, `bin/loom-worker`.

The tick starts work only for an issue that has a thread, so an `approved:`
line in `plan/issues` is not what reaches it. An issue reaches the tick when
its owner hands it in with `loom approve`:

    ./bin/loom approve --repo=NAME --issue=plan/issues/<id>-<slug>.md

That opens the thread in state `waiting`, and a pass queues its first attempt
once every issue it names in `blocked-by` has landed. A file on `main` with an
`approved:` line and no thread is never worked, which is what keeps work that
landed before the tick existed from being run a second time.

## Hand loom one issue

`loom approve` hands loom one issue:

    ./bin/loom approve --repo=app --issue=plan/issues/0090-add-loom-approve.md [--base=main]

It reads the file at `--base`'s commit, never the working tree, and opens one
thread for it in `waiting`, with that commit as the thread's input commit. It
prints one line naming the issue, the commit and the state. It refuses, and
writes no row, when the file is not there at that commit, when its front matter
holds no `approved:` date there, when the target and issue already have a
thread, or when a `blocked-by` id has no thread yet.

## Stop an issue, and start it again

`loom withdraw` takes an approval back before it lands, and `loom resume`
starts a stopped issue again:

    ./bin/loom withdraw --repo=app --issue=ID --reason=TEXT
    ./bin/loom resume   --repo=app --issue=ID [--reason=TEXT]

A withdrawal parks the thread with the owner's reason, and the tick leaves a
parked thread alone. A resume moves a parked thread back to `ready`, and the
next pass queues an attempt for it. It prints one line naming the target, the
issue and the new state, and it exits 0. It refuses, exits 1, and writes
nothing, when there is no thread for that issue, when the thread is not parked,
or when the issue was withdrawn: a withdrawn issue is approved again by a
commit that adds its `approved:` line, not by this command. A missing or
unknown flag exits 2.

## Move issues to a new install

A new version of loom goes into a new folder, beside the one that is running.
`loom migrate` moves the threads of the old install into the new one. Run it in
the new install, and read the plan it prints before it writes anything:

    ./bin/loom migrate --from=../old --dry-run
    ./bin/loom migrate --from=../old [--repo=NAME]

The first form prints what the second would do and writes nothing. What the
command does with a thread depends on its state:

| the thread's state | what the command does |
|---|---|
| `landed` | `copy`: the commit is already on `main`, so the new install only needs the row |
| `waiting`, `ready`, `parked` | `move`: the row is copied and the old thread is parked |
| `running`, `candidate` | `leave`: work that has started finishes in the install where it started |

The last line counts each of the four outcomes, and `--repo=NAME` plans only
that target's threads. It exits 0 when it prints the plan, 1 when the old
install's store cannot be opened or a write fails, and 2 on a missing or unknown
argument.

## Choose the merge step

A target repository names how a finished branch becomes a commit on `main` in
`.loom/forge`. The file holds one word: `local` or `github`. Space and line
ends around the word do not count.

    # .loom/forge, on main, one word
    local

`local` is the merge step a repository with no such file gets, and it is what
loom does today: push the branch, take the land lock, merge `main` into it, run
`.loom/checks` from `main` in a container on this machine, and push the tested
tree. `github` pushes the branch and opens one pull request, arms auto-merge,
and reads the pull request's verdict on each pass until the site merges it.

A pass reads the word from the base branch's commit, never from a job's branch
and never from the working tree, so a branch cannot choose the merge step its
own landing goes through. `.loom/` is a path the gate refuses a candidate to
change, so committing `.loom/forge` on a job's branch is refused as `policy`.

A word that is neither is a mistake, and the pass stops rather than pick one:
`loom weaver tick` exits 2 before it applies an action, and its line names the
word and the two it accepts.

### What the GitHub merge step needs

The `github` step runs the `gh` command, so it needs:

- `gh` installed and signed in, on the `PATH` the tick runs with, as
  `gh auth status` reports it for the same user;
- a `main` branch on GitHub that requires the check named `checks` before it
  merges. Auto-merge waits for that required check; a site that requires none
  merges the pull request before its checks have run.

## Not here yet

The runner, the land, and the `.loom/checks` gate come next. `run`, `land`, `pr`,
`session`, `serve` and `issue` belong to open lanes (`LANES.md`).
