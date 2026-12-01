# Isolation: how much, and what for

Status: 2026-11-29. Answers: **what has to be walled off, and does the wall
cost money or just care?**

## So what

The threat here is not a hostile tenant. It is an agent with a tool loop and a
credential: it can write outside its worktree, push to a ref it should not,
read an API key it does not need, or start a compile that eats the box. Every
one of those is fixed with mounts, a scoped credential, cgroups and an egress
rule — none of it needs a hypervisor, and all of it is free.

MicroVMs (Firecracker, gVisor, E2B) are the right answer to a different
question: running code you do not trust at all. Pay for that when the agent
itself is untrusted, not before.

## The walls, in order of value

| control | mechanism | prevents | cost |
|---|---|---|---|
| **scoped git credential** | a key or helper that can push **only** `refs/heads/job/*`, never force-push | an agent landing its own work | €0 |
| **mounts** | the agent sees its worktree and its target dir; not `/srv/repos`, not the host | writing to `main`, to another job, to the host | €0 |
| **cgroups** | `--cpus`, `--memory`, `--pids-limit` (Docker) or `systemd-run --scope -p CPUQuota= -p MemoryMax=` | one runaway build starving the rest | €0 |
| **no daemon socket** | never mount `/var/run/docker.sock` into a worker | a container that is root on the host by accident | €0 |
| **egress allowlist** | bridge + iptables, or `--network none` for jobs that need no model | exfiltration, surprise downloads, a loop that costs money | €0 |
| **spend-capped API key** | one key per worker with a hard monthly cap | a tool loop that bills $500 overnight | €0 |
| **user namespaces** | rootless Docker/Podman, or `userns-remap` | a kernel bug that becomes an escape | €0 |
| **seccomp + no new privileges** | Docker defaults, `--security-opt no-new-privileges` | the easy local escalations | €0 |
| **gVisor (`runsc`)** | user-space kernel, `--runtime=runsc` | a real kernel escape | €0, and a syscall overhead that is workload-dependent |
| **Firecracker / E2B / Modal** | KVM microVM per task | a compromised agent that must not touch the host at all | $0.05–0.18 per core-hour |

Sources: https://raw.githubusercontent.com/google/gvisor/master/README.md,
https://raw.githubusercontent.com/firecracker-microvm/firecracker/main/README.md,
https://raw.githubusercontent.com/containers/bubblewrap/main/README.md,
https://e2b.dev/pricing,
https://tailscale.com/pricing (the tailnet in the diagram is
free at this size: up to 6 users, unlimited devices).

## The cheap stack, concretely

```
host
├── loom serve (127.0.0.1)          loopback + Tailscale; no public ingress
├── loom-reap.timer                 the only other fence advance
├── /srv/repos/<slug>.git           writable by the shim only
└── worker container wN
    ├── shim: claim → worktree add → prepare → run AGENT_CMD → report
    ├── /srv/work/<job>             rw   (the only repo path the agent sees)
    ├── /srv/work/<job>.target      rw
    ├── /srv/log/<job>.log          rw
    ├── /srv/repos, /var/lib/loom   NOT mounted while the agent runs
    ├── --cpus 4 --memory 16g --pids-limit 4096
    ├── egress: model provider + the cache bucket + the git remote only
    └── git credential: push to refs/heads/job/<id> only
```

Two details that are easy to get wrong:

- **The shim and the agent are two trust levels.** `git worktree add` writes
  into the bare clone's admin directory, so *the shim* needs `/srv/repos`
  writable. The *agent* does not, and should not see it. That is a two-phase
  mount, not one container flag.
- **The nightly work needs no network.** Mutation runs and exhaustive model
  checks call no model. Run them with `--network none`: it is free isolation
  and a guarantee that a mutation cannot phone home for instructions.

## When to pay for a microVM

Move up to gVisor or Firecracker when one of these becomes true:

- the tasks stop being instructions you wrote and start being text from
  elsewhere;
- more than one person (or more than one organisation) supplies tasks;
- an agent starts executing commands it invented, rather than the ones its
  configuration allows;
- the fleet hosts a repository whose *tests* are untrusted code.

Until then a microVM buys a real safety property at a real throughput cost, and
the property is not the one that is actually at risk. The failure this fleet
has to survive is a credential in the wrong place and a target dir shared
between two builds — both are mount and cgroup problems.

## The credential, which is the part people skip

`ISO-nomain` requires that a worker cannot write `main`. Three ways, in
increasing strength:

1. a **deploy key per worker** on the remote, with a branch-protection rule
   that only allows `refs/heads/job/*`;
2. a **credential helper** that rejects any ref outside `job/*` before it
   reaches the remote (belt and braces; the agent could bypass a helper, so
   this is not the primary control);
3. a **local bare clone as the only remote the worker sees**, with one
   trusted process doing the push. The worker has no network route to the real
   remote at all.

Option 3 is the one that survives an agent that decides to `git push --force
origin main`. It is more machinery, but it moves the whole question out of the
agent's reach. It is worth doing before the fleet grows, not after.

## API keys are a cost control too

An agent loop that gets into a retry cycle can spend more in an hour than the
box costs in a year. Per-worker keys with a hard monthly cap, and a separate
key for the nightly verification runs (which spend nothing), turn a runaway
into a failed job rather than a bill. This is the cheapest reliability feature
in the whole design and it is one environment variable per container.
