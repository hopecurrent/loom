---
id: 0035-state-outside-the-tree
blocked-by: [0042-spending-caps]
budget: 2
touches: [src/, bin/, scripts/move-state.sh, test/, README.md, AGENTS.md, GETTING-STARTED.md, DESIGN.md, LANES.md]
brief: plan/issues/0035-state-outside-the-tree.md
resolves: [runtime-state-outside-source-tree, runtime-config-from-environment]
size: M
---
# Loom keeps its state outside the source tree

Accepted by the owner, 2026-12-03. Written by the principal.

Loom resolves `var/` against the directory it starts in. Each worktree gets its
own empty store, a `git clean -fdx` deletes the store and the worker key, and
only `.gitignore` keeps the key out of a commit. The spec's rules
`runtime-state-outside-source-tree` and `runtime-config-from-environment`
(accepted 2026-12-03) forbid all three.

## Seam

Loom and the deployment, and where loom keeps what it writes.

## What to build

- One state root. `LOOM_STATE_DIR` names it. Without it, loom uses
  `$XDG_STATE_HOME/loom`, and `~/.local/state/loom` when that is unset too.
- Every path that reads `var/` today resolves under the root instead: the
  stores (`loom.db`, `fix.db`, `land.db`, `weaver.db`), `repos/`, `worktrees/`,
  `log/`, `homes/`, `usage/`, `weavers/`, `fix/`, and the deployment's
  `agent.sh`, `agent/` and `worker.sb`.
- `bin/loom` and `bin/loom-worker` read the same root. Neither falls back to
  the checkout.
- `scripts/move-state.sh FROM TO`: copies each store with SQLite's backup (the
  stores run in WAL mode, so a file copy can miss writes), copies the other
  directories except `worktrees/`, prunes the bare clones' worktree records,
  and leaves `FROM` in place. It refuses when `TO` already holds a store.
- The docs name the root and the variable, and no longer name `var/`.

## Invariants

1. Loom writes nothing inside its checkout. (Tier 6: a test runs `enqueue`,
   `claim` and a fake-agent run from a temporary working directory, with
   `LOOM_STATE_DIR` set, and asserts that `git status --ignored` in the
   checkout shows nothing new.)
2. Two checkouts share one store. (Tier 6: a test enqueues from one temporary
   directory and claims from another.)
3. The move copies every row. (Tier 6: a test fills a store, moves it, and
   compares row counts table by table.)

## Definition of done

`./checks` exits 0. The three tests in Invariants fail on the base and pass on the
branch. `grep -rn "var/" src bin` prints only comments that name the old layout.

## Verification

```sh
./checks
node --test test/state.test.ts
./bin/loom issue check plan/issues/0035-state-outside-the-tree.md
grep -rn '"var/' src bin
```

## Non-goals

- Moving the live `var/`. The principal runs `scripts/move-state.sh` after this
  lands, with the owner's go.
- Moving job worktrees. Their branches stay in the bare clones; the worktrees
  are a cleanup the owner decides.
- Containers (0036).

## Surface delta

added: `LOOM_STATE_DIR`, `scripts/move-state.sh`, `test/state.test.ts`

modified: every module that names `var/`, both scripts in `bin/`, the docs, `LANES.md`

## Size

M
