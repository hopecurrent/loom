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

## Not here yet

The runner, the land, and the `.loom/checks` gate come next. `run`, `land`, `pr`,
`session`, `serve` and `issue` belong to open lanes (`LANES.md`).
