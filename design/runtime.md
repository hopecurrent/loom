# Where loom runs, and what it keeps

Status: 2026-11-29. The durable state is one SQLite file and the git remote.
Everything else is rebuilt or regenerated. That is what makes the deployment a
choice rather than an architecture.

## The short answer

Loom's core needs seven things, named in `design/needs.md`: a durable
single-writer store, a cost table that shares it, a git remote, a workspace, a
runner, a clock, and a notifier. The default adapters are Node 24, a SQLite file, and the `git` command-line
tool, which is why the box keeps appearing in this file; the box is an adapter
choice, not a rule. A Durable Object supplies the store as well as a file
does; nothing but a container can supply the workspace.

## The parts, and what each one keeps

| part | durable state | where | written by | lost if the machine dies? |
|---|---|---|---|---|
| `src/core` (states, fence, expiry, selection) | none | memory | — | nothing to lose |
| `src/store` (jobs, leases, events) | **`var/loom.db`** | one SQLite file, WAL | the broker, one writer | leases and queue state; work is not lost |
| `src/ledger` (rates, runs, sessions, reconciliations) | **the same `var/loom.db`** | as above | whoever spends money | the month's running total, not the code |
| runs' logs | `var/log/<id>.log` | local disk | the runner | the log; the branch is already pushed |
| worktrees and target dirs | `var/worktrees/<id>` | local disk, **never shared** | the runner | nothing: rebuilt from git |
| session records | `var/sessions/<id>.md` | local disk | the session | the sentence, not the work |
| cost export | `var/costs/YYYY-MM.csv` | local disk, regenerable | `loom cost export` | nothing: regenerate from the DB |
| the land lock | **a row in `var/loom.db`** | same file as the store | `loom land` | the lock; never the landing |
| the code | **the git remote** | wherever it is hosted | whoever lands | nothing if the remote survives |

Two consequences follow, and they are the whole point:

1. **The database and the lock must live in the same file.** A lock in one place
   and the queue in another is two writers, which is the failure the fence exists
   to prevent.
2. **The store is single-writer and transactional, wherever it lives.** A file on
   the disk of the process that writes it, or a Durable Object. Never a network
   filesystem: SQLite over NFS is corruption with extra steps.

## How each part is run

| part | how | how often |
|---|---|---|
| the broker | the `loom` CLI itself, one process, one writer | a command, or a long-running `loom serve` when it exists |
| the reaper | `loom reap` | every few seconds, from a timer |
| the runner | one process per slot: `loom run` | while there is work |
| the lander / PR path | `loom land` or `loom pr` | once per finished branch |
| the session | `loom session start …` | once per sitting |
| the cost report | `loom cost report`, `loom cost export` | on demand, and at session close |

Only the broker, the reaper, and the `cost` verbs exist as commands today. The
runner, the lander, and the session are open lanes (`LANES.md`); the command
names in this table are the shape those lanes take, not present code.

No daemon runs today beyond the command that is running. The repo has one in
`deploy/` (`loom.service` and a reap timer) for the box deployment, and that file
is one deployment among them. `deploy/` is Rust-era and says so at its top;
treat it as the previous deployment, not instructions, until 0006 lands.

## Three deployments, and what moves

| deployment | broker + DB | runner | what is shared | cost shape |
|---|---|---|---|---|
| **the machine in front of you** | local disk | a child process, a worktree | nothing | free, and the machine is busy |
| **one rented box** | local disk on the box | a container per slot (`deploy/`) | the bare clone and the sccache bucket | flat per month, no charge for idle |
| **a sandbox fleet** | a small VM or a Worker + Durable Object | one sandbox per task | the git remote, the sccache bucket | per second, nothing for idle |

The third row is the one that changes code: the broker moves to where the DB can
live (a VM, or a Durable Object with its SQLite), the runner becomes stateless
(clone, work, push `job/<id>`, exit), and the handoff between them is the git
remote rather than a shared worktree. The fence and the lock stay in the broker;
neither belongs in a sandbox.

## Backup, in one paragraph

The only thing worth backing up is `var/loom.db`. Copy it with the WAL
checkpointed (`sqlite3 var/loom.db '.backup var/loom-backup.db'`), keep it out of
the repository, and restore it next to the broker. Losing it loses custody and
the month's ledger, not a single commit: the branches and the remote are the
work, and the checks live in the repository.

## What this rules out

- a broker that writes from two machines at once: one writer, or move selection
  into SQL with `SKIP LOCKED` (see `specs/02-leases.md`);
- a shared worktree or target dir between runners: `ISO-target` and `ISO-cleanup`;
- the DB on a mounted bucket, an NFS share, or a sandbox's ephemeral disk.
