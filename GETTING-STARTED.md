# Getting started

Loom needs Node 24 and git. Run it from the checkout; nothing goes on the PATH.

## Install and check

    npm ci
    ./checks                 # node --test, eslint, tsc
    ./bin/loom version       # loom 0.0.1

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

A tick fetches the clone before it reads `main`, so the clone's fetch setting
has to name every branch into the clone's own refs, not into a remote-tracking
ref a worktree will never see:

    git -C /srv/repos/<name>.git config remote.origin.fetch '+refs/heads/*:refs/heads/*'

Without it `base` names a commit the box does not have, and the tick finds no
thread to open. `deploy/README.md` says the same thing under the bare clone.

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

## Not here yet

The runner, the land, and the `.loom/checks` gate come next. `run`, `land`, `pr`,
`session`, `serve` and `issue` belong to open lanes (`LANES.md`).
