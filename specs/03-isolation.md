# The specification of isolation

**Reader.** Whoever writes the worker image and the shim a worker runs. After
reading, they can run ten workers over one repository at once without any of
them corrupting the others or the repository.

MUST, MUST NOT, and SHOULD have the meaning RFC 2119 and RFC 8174 give them, and
stand only in requirements. Requirements start with their ids.

## Summary

Every worker gets its own checkout, its own build directory, and no way to write
anything the fleet has not offered it. The shared things are read-only and
content-addressed: the object store and the compile cache.

The three things that must never be shared are a working tree, a target
directory, and a credential that can write `main`.

## 1. Words

| word | meaning here |
|---|---|
| bare clone | one repository at `/srv/repos/<slug>.git`, the source of every worktree |
| worktree | one job's checkout, at `/srv/work/<job-id>` |
| target dir | where a Rust build writes, one per job |
| cache | the content-addressed compile cache (`sccache`), shared and read-through |
| job ref | `refs/heads/job/<job-id>`, the only ref a worker may push |
| shim | the script a worker runs: claim, prepare, run the agent, report |

## 2. Requirements

### 2.1 The checkout

**`ISO-worktree`.** Each job MUST run in its own `git worktree` of the bare
clone, at a path derived from the job id, based on the job's `base`.

**`ISO-cleanup`.** A worktree MUST be removed when its job finishes or is
reaped. A reap MUST also delete any partial output the job left.

**`ISO-target`.** A job MUST have a `CARGO_TARGET_DIR` that no concurrently
running job shares. One directory per worker satisfies this when a worker runs
one job at a time; one directory per job also does. Two concurrent jobs MUST
NOT share one target directory.

**`ISO-incremental`.** Incremental build state MUST NOT be shared between jobs.

### 2.2 The cache

**`ISO-cache`.** The compile cache MUST be content-addressed and MUST be safe
for concurrent readers and writers. One bucket is shared by every worker and by
the developer's laptop.

**`ISO-cache-fail`.** A cache failure MUST degrade to a cache miss. It MUST NOT
fail a build and MUST NOT fail a job.

### 2.3 Writing

**`ISO-ref`.** A worker MUST push only to `refs/heads/job/<job-id>`.

**`ISO-nomain`.** A worker MUST NOT hold a credential that can write to the
`main` branch or force-push any ref.

**`ISO-local`.** A worker MUST NOT write outside its worktree, its target
directory, and its log.

### 2.4 Resources

**`ISO-limits`.** Every worker MUST run under a CPU and memory cap, so one
runaway compile cannot starve the rest of the box.

**`ISO-network`.** A worker MUST reach only what its task needs: its model
provider, the cache, and the remote's job-ref namespace.

**`ISO-github-agent`.** The command that runs a job on a GitHub runner MUST
bring back the job's branch, its usage lines, and its log, and a stop MUST
cancel the remote run.

**`ISO-log`.** Every worker MUST write a log the fleet can name from the job id,
and MUST NOT depend on a terminal being attached.

**`ISO-agent-script`.** The script that starts the agent MUST name no path
outside its arguments and its settings, and MUST NOT print a credential.

**`ISO-github-job`.** On a GitHub runner the agent's step MUST hold no token
for the repository, and the workflow MUST push only `job/<job>`. A repository
whose workflow does this MUST have `main` protected before the workflow is
installed, so that the one token it does hold cannot write `main` (`ISO-nomain`).

## 3. Informative

The one honest cost here is disk: ten worktrees of a large Rust repository plus
their target directories. Content-addressed caching keeps the rebuild cheap but
not the disk. Budget for it up front rather than discovering it during a burst.
