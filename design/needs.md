# Loom is a core with injected needs

Status: 2026-11-29. The correction to `design/runtime.md`: there is no box in
the design. A core needs eight things, and adapters supply them. A box, a sandbox, and a Durable Object are three adapter sets, not three
architectures.

**Names.** The pattern is usually called *ports and adapters* (Alistair
Cockburn, 2005) and its interfaces *ports*. This repository says **needs**, and
**adapters** for what supplies them: a port already means a network port to
most readers, and the org's writing rules prefer the plain word.

## What the code needs, and nothing else

```ts
export interface Clock   { now(): number }
export interface Notify  { send(subject: string, body: string): Promise<void> }
export interface Cost    { add(row: RunCost): Promise<void> }

/** Durable, single-writer, transactional. The only thing that must survive. */
export interface Jobs {
  enqueue(job: JobInput): Promise<Job>;
  claim(worker: string, ttlMs: number, now: number): Promise<Lease | null>;
  heartbeat(id: string, fence: number, now: number): Promise<boolean>;
  finish(id: string, fence: number, outcome: Outcome, now: number): Promise<boolean>;
  reap(now: number): Promise<number>;
  lease(id: string): Promise<Lease | undefined>;
  events(after: number): Promise<Event[]>;
  transaction<T>(fn: (tx: Jobs) => Promise<T>): Promise<T>;
}

/** The git remote: the code's source of truth. */
export interface Repo {
  fetch(): Promise<void>;
  head(ref: string): Promise<string>;
  mergeMain(branch: string): Promise<{ ok: boolean; head?: string; conflict?: string }>;
  push(ref: string, head: string): Promise<void>;
  checksAt(ref: string): Promise<string[]>;   // `.loom/checks` read from a ref, not a tree
  treeOf(ref: string): Promise<string>;
}

/** A branch offered to the gate. */
export interface Candidate {
  repo: string;
  branch: string;
  base?: string;
  remote?: string;
}

/** Candidate to main, on whatever hosts the gate. */
export interface Forge {
  submit(candidate: Candidate): Promise<void>;
  land(candidate: Candidate): Promise<LandOutcome>;
}

/** One task's checkout, on whatever runs commands. */
export interface Workspace {
  create(base: string): Promise<string>;
  free(path: string): Promise<void>;
  run(cmd: string, env: Record<string, string>, timeoutMs: number): Promise<ExecResult>;
}

/** The agent harness. Loom never learns what it is. */
export interface Runner { run(job: Job, workspace: string): Promise<ExecResult> }
```

`createLoom({ clock, notify, cost, jobs, repo, forge, workspace, runner })` returns the
use cases (`enqueue`, `claim`, `beat`, `finish`, `reap`, `land`, `pr`, `session`)
and `src/core` (states, fence, expiry, selection) stays pure, taking `now` as
an argument. That is the whole design: **the needs are named at the top, and
the behaviour below them never asks where they came from.**

## The adapters, and where each can live

| need | least it can be | adapters that exist or are planned | can a Worker + DO supply it? |
|---|---|---|---|
| `Jobs` | one durable, transactional, single-writer store | a SQLite file; a **Durable Object's SQLite**; Postgres | **yes**: a DO is exactly one writer per object |
| `Cost` | a table | the same store, in the same transaction | **yes** |
| `Clock` | `Date.now` | the runtime's clock; a test's fixed clock | yes |
| `Notify` | a file and a line | stdout, email, Slack, a webhook | yes |
| `Repo` | git fetch/merge/push plus read a file from a ref | the `git` command-line tool | **partly**: a Worker can fetch and read via the API, but not clone, merge or run `checks` |
| `Forge` | a branch, a base, and a verdict | the local git adapter takes the lock, merges, runs checks, and pushes; a hosted forge opens a pull request, arms auto-merge, and reads the required check, or the queue | **partly**: a Worker can open a pull request and read checks, but the local land needs a filesystem |
| `Workspace` | a directory | a local dir; a container volume; a sandbox | **no**: no filesystem in a Worker |
| `Runner` | a command in a checkout | a child process; a container; a sandbox | **no**: no subprocess in a Worker |

The `Repo` need is git. The `Forge` need is the step from a finished branch to
`main`: the local adapter takes the lock, merges, runs `.loom/checks` from
`main`, and pushes; a hosted forge pushes, opens a pull request, arms
auto-merge, and reads the required check or the queue. The caller sees a
`LandOutcome` either way.

So: **a Worker + Durable Object can be the broker and hold the database. It
cannot be the runner.** The split is not a compromise; it is what the ports
already say. The broker's needs (durable single-writer state, a clock, a
notifier) are all satisfiable at the edge; the runner's needs (a filesystem, a
toolchain, subprocesses) are not, and belong to a sandbox or a machine.

## What you have with only the code

The code plus seven adapters. The minimum useful set, and nothing more:

| adapter | minimum | what it costs |
|---|---|---|
| `Jobs` | SQLite on local disk | nothing |
| `Cost` | the same database | nothing |
| `Clock` | `Date.now` | nothing |
| `Notify` | a line in `var/sessions/<id>.md` | nothing |
| `Repo` | `git` against the remote | a remote |
| `Workspace` | a directory under `var/worktrees` | disk |
| `Runner` | the agent command | whatever runs the agent |

That is today's local mode: `loom` on the machine in front of you, with a SQLite
file and a git remote. It needs no box, no service, and no account.

## Two adapter sets worth naming

| | **local** | **edge broker + sandbox runners** |
|---|---|---|
| `Jobs`, `Cost` | SQLite file | Durable Object SQLite |
| `Clock`, `Notify` | runtime, a file | runtime, a webhook |
| `Repo` | `git` CLI | the forge API to open a PR; `git` inside the sandbox |
| `Workspace` | `var/worktrees/<id>` | the sandbox's own disk |
| `Runner` | a child process | the sandbox, via its SDK |
| what must be up | nothing | nothing that outlives a request except the DO |
| what can be lost | the worktree | the sandbox, entirely |

In the second set the handoff between broker and runner is the **git remote**:
the broker says "clone this base, push `job/<id>`", the sandbox does it, and
neither shares a filesystem. The fence and the lock stay in the broker because
they're state; the worktree and the toolchain stay in the sandbox because they
aren't.

## The rule this keeps

`specs/` states rules, not deployments. Each rule names a need, so the same
test runs against two adapters:

- `ISO-target` asks about `Workspace`.
- `LEASE-*` asks about `Jobs`.
- `GATE-checks-source` asks about `Repo.checksAt`.

That's what lets one test pass against a SQLite file and against a Durable
Object. It's also why "where does loom run" has no single answer for a README.
