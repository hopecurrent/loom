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
    ./bin/loom beat j1 --fence=1
    ./bin/loom done j1 --fence=1
    ./bin/loom leases                 # who holds what
    ./bin/loom events                 # the record
    ./bin/loom reap                   # take back an expired lease

The store is `var/loom.db`, created in the checkout.

## Not here yet

The runner, the land, and the `.loom/checks` gate come next. `run`, `land`, `pr`,
`session`, `serve` and `issue` belong to open lanes (`LANES.md`).
