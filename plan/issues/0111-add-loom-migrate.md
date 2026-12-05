---
id: 0111-add-loom-migrate
blocked-by: [0110-write-a-migration-plan-to-the-stores]
budget: 1
touches: [src/migrate.ts, src/main.ts, src/cli.ts, specs/01-jobs.md, test/migrate-command.test.ts, GETTING-STARTED.md]
brief: plan/issues/0111-add-loom-migrate.md
resolves: []
approved: 2026-12-05
size: S
---
# Add `loom migrate` to move issues from another install

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

Loom has the parts of a migration between two installs: a plan, its printed form, and the function that writes the plan. The owner has no command that runs them.

## Cause

No command calls `planMigration`, `migrationLines`, or `applyMigration`.

## Seam

One new command function in `src/migrate.ts`, one block in `src/main.ts`, and one line in `src/cli.ts`. The command holds no rule of its own. Follow `resumeCommand` in `src/approve.ts` for the shape of the function and of its `deps`. Change none of the three functions and no file in `src/core`.

## What to build

Build exactly what this section lists. Use the names, the signatures, and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- `src/migrate.ts` exports these two names:

```ts
export const MIGRATE_USAGE = "usage: loom migrate --from=PATH [--repo=NAME] [--dry-run]";

export function migrateCommand(
  argv: readonly string[],
  deps: { cwd?: string; now?: () => number; out?: (line: string) => void; err?: (line: string) => void } = {},
): number
```

- The command accepts three arguments: `--from=PATH`, `--repo=NAME`, and the bare word `--dry-run`. For any other argument, for an empty `PATH` or `NAME`, and for a missing `--from`, the command sends `MIGRATE_USAGE` to `err` and returns 2.
- The command then does these steps in order:
  1. `fromDir` is `resolve(cwd, PATH)`. Open `join(fromDir, "var", "weaver.db")` with `ThreadDb.openReadOnly`. When that call throws, send `loom migrate: ` and the error's message to `err`, and return 1.
  2. Open the new install's store with `ThreadDb.open(resolve(cwd, DEFAULT_THREADS_DB))`. `DEFAULT_THREADS_DB` comes from `src/tick.ts`.
  3. Call `planMigration(oldStore.all(), newStore.all(), NAME)`. Close the read-only store.
  4. Send each line of `migrationLines(steps, dryRun)` to `out`.
  5. With `--dry-run`, close the new store. Return 0.
  6. When no step has the action `copy` or `move`, close the new store. Return 0.
  7. Open the old store with `ThreadDb.open`, call `applyMigration` with `hereDir` set to `cwd`, close both stores, and return 0. When `applyMigration` throws, send `loom migrate: ` and the error's message to `err`, close both stores, and return 1.
- `src/main.ts` gains a block for `argv[0] === "migrate"` after the block for `resume`, in the same form.
- `USAGE` in `src/cli.ts` gains this line after the line for `resume`: `  migrate --from=PATH [--repo=NAME] [--dry-run]   (move issues from another install)`.
- Add the rule `JOB-migrate` to section 2 of `specs/01-jobs.md`, after `JOB-migrate-write`. The rule states the three arguments, the seven steps, and the three exit statuses.
- `GETTING-STARTED.md` gains the section `## Move issues to a new install`, after the section "Stop an issue, and start it again". The section shows the command with `--dry-run` first and without the flag second, and holds the table from `JOB-migrate-status`.

## Definition of done

`./checks` exits 0. `test/migrate-command.test.ts` is the one test file for `JOB-migrate`. Each case makes two folders, `old` and `new`, in a new temporary folder, and removes the temporary folder at the end. The test fills `old/var/weaver.db` through `ThreadDb.open` and `copyIn`, and closes the store before the command runs. The test calls `migrateCommand` with `cwd` set to `new`, `now` returning 9000, and `out` and `err` that collect lines. "The bytes" means `readFileSync` of a `weaver.db` file itself.

Every case uses this thread, with the named fields changed:

```ts
const BASE: Thread = {
  target: "app", issue: "0001-a", inputCommit: "a".repeat(40), model: "m",
  budgetMicroUsd: 1_000_000, budgetAttempts: 2, state: "waiting", attempts: [],
  spentMicroUsd: 0, candidate: null, landedCommit: null, reason: null,
  createdAt: 1000, updatedAt: 2000,
};
```

The test file has five cases:

1. The old store holds `0001-a` in state `landed` with a `landedCommit`, `0002-b` in state `waiting`, and `0003-c` in state `running`. `migrateCommand(["--from=../old"])` returns 0. The new store holds `0001-a` and `0002-b` and no other thread. In the old store, `0002-b` is `parked` and `0003-c` still equals the thread that went in. The last line sent to `out` is `migrate: 1 copied, 1 moved, 1 left, 0 already here`. This case fails on the base.
2. With the same old store, `migrateCommand(["--from=../old", "--dry-run"])` returns 0. The last line is `migrate: 1 would copy, 1 would move, 1 left, 0 already here`. The bytes of the old store are equal before and after, and the new store holds no thread.
3. The old store holds `BASE` and a copy of `BASE` with `target: "web"`. After `migrateCommand(["--from=../old", "--repo=web"])`, the old thread with the target `app` is still `waiting`, and the new store holds one thread.
4. With no folder `old`, the command returns 1, and one line sent to `err` starts with `loom migrate: no thread store at `. Afterwards no folder `old` exists.
5. `migrateCommand([])` and `migrateCommand(["--from=../old", "--force"])` each return 2 and send `MIGRATE_USAGE` to `err`.

## Verification

```sh
./checks
node --test test/migrate-command.test.ts
./bin/loom issue check plan/issues/0111-add-loom-migrate.md
```

## Non-goals

- Sharing the day's spending cap between two installs. Each install counts its own runs.
- Choosing single issues by id.
- Moving threads back. The owner runs the command in the other install for that.
- Editing `LANES.md`.

## Surface delta

added: `loom migrate`, `migrateCommand`, `MIGRATE_USAGE`, `test/migrate-command.test.ts`, `JOB-migrate`

modified: `src/migrate.ts`, `src/main.ts`, `src/cli.ts`, `specs/01-jobs.md`, `GETTING-STARTED.md`

## Size

S
