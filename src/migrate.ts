// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * A migration plan as lines of text (`JOB-migrate-lines`).
 *
 * `planMigration` returns the steps a migration takes; this file turns those
 * steps into what the owner reads: one line per step, in order, and a last line
 * that counts what the plan does with each action. With `dryRun` the lines read
 * as what would happen, and nothing else changes.
 *
 * `applyMigration` carries a plan out against the thread stores of the two
 * installs (`JOB-migrate-write`): one `copyIn` per copy or move, and a `park`
 * of the old thread for a move. Nothing else of the old install is written.
 */

import { join, resolve } from "node:path";
import { planMigration } from "./core/index.ts";
import type { MigrationAction, MigrationStep } from "./core/index.ts";
import { DEFAULT_THREADS_DB } from "./tick.ts";
import type { ThreadDb } from "./thread.ts";

const WORD: Record<MigrationAction, string> = {
  copy: "copied",
  move: "moved",
  leave: "left",
  "already-here": "already here",
};

const DRY_WORD: Record<MigrationAction, string> = {
  copy: "would copy",
  move: "would move",
  leave: "left",
  "already-here": "already here",
};

/**
 * One line for each of `steps`, in its order, then the count of each action.
 * The step's line is `migrate TARGET: ISSUE, STATE, WORD`, and the last line is
 * `migrate: A …, B …, C …, D …`.
 */
export function migrationLines(
  steps: readonly MigrationStep[],
  dryRun: boolean,
): string[] {
  const words = dryRun ? DRY_WORD : WORD;
  const lines: string[] = [];
  const counts: Record<MigrationAction, number> = {
    copy: 0,
    move: 0,
    leave: 0,
    "already-here": 0,
  };
  for (const step of steps) {
    const { thread, action } = step;
    lines.push(`migrate ${thread.target}: ${thread.issue}, ${thread.state}, ${words[action]}`);
    counts[action] += 1;
  }
  lines.push(
    `migrate: ${counts.copy} ${words.copy}, ${counts.move} ${words.move}, ` +
      `${counts.leave} ${words.leave}, ${counts["already-here"]} ${words["already-here"]}`,
  );
  return lines;
}

/** The two installs a migration runs between, and the time it runs at. */
export interface MigrationStores {
  /** The old install's store, open for writing. */
  from: ThreadDb;
  /** The new install's store. */
  here: ThreadDb;
  /** The folder of the old install. */
  fromDir: string;
  /** The folder of the new install. */
  hereDir: string;
  now: number;
}

/**
 * Carry out `steps`, in order, against the two stores (`JOB-migrate-write`).
 *
 * A `copy` writes the thread into the new store; a `move` writes the same copy
 * and then parks the old thread with the folder it went to. A `leave` and an
 * `already-here` write nothing. A copy the new store refuses moves nothing,
 * and an old thread that is already parked keeps its own reason. Any other
 * refusal of the park is thrown, and the steps before it stay written.
 */
export function applyMigration(
  steps: readonly MigrationStep[],
  stores: MigrationStores,
): void {
  const { from, here, fromDir, hereDir, now } = stores;
  for (const step of steps) {
    const { thread, action } = step;
    if (action !== "copy" && action !== "move") continue;
    const copied = here.copyIn(thread, now, "from " + fromDir);
    if (!copied.ok) continue;
    if (action !== "move") continue;
    const parked = from.park(thread.target, thread.issue, now, "moved to " + hereDir);
    if (!parked.ok) {
      if (parked.reason === "parked") continue;
      throw new Error(`migrate ${thread.target}: ${thread.issue}: ${parked.message}`);
    }
  }
}

export const MIGRATE_USAGE =
  "usage: loom migrate --from=PATH [--repo=NAME] [--dry-run]";

export interface MigrateDeps {
  cwd?: string;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/**
 * `loom migrate`: move the threads of another install into this one
 * (`JOB-migrate`). It holds no rule of its own: it reads the old install's
 * store, plans with `planMigration`, prints with `migrationLines`, and writes
 * with `applyMigration`. A dry run prints the plan and writes nothing.
 */
export async function migrateCommand(
  argv: readonly string[],
  deps: MigrateDeps = {},
): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));

  let from: string | undefined;
  let repo: string | undefined;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    const match = /^--(from|repo)=(.*)$/.exec(arg);
    if (match?.[1] === undefined || match[2] === undefined || match[2] === "") {
      err(MIGRATE_USAGE);
      return 2;
    }
    if (match[1] === "from") from = match[2];
    else repo = match[2];
  }
  if (from === undefined) {
    err(MIGRATE_USAGE);
    return 2;
  }

  const fromDir = resolve(cwd, from);
  const now = (deps.now ?? Date.now)();
  const { ThreadDb: Open } = await import("./thread.ts");

  let old: ThreadDb;
  try {
    old = Open.openReadOnly(join(fromDir, "var", "weaver.db"));
  } catch (error) {
    err(`loom migrate: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const fresh = Open.open(resolve(cwd, DEFAULT_THREADS_DB));
  let steps: MigrationStep[];
  try {
    steps = planMigration(old.all(), fresh.all(), repo);
  } finally {
    old.close();
  }

  for (const line of migrationLines(steps, dryRun)) out(line);

  if (dryRun) {
    fresh.close();
    return 0;
  }
  if (!steps.some((step) => step.action === "copy" || step.action === "move")) {
    fresh.close();
    return 0;
  }

  let writable: ThreadDb;
  try {
    writable = Open.open(join(fromDir, "var", "weaver.db"));
  } catch (error) {
    err(`loom migrate: ${error instanceof Error ? error.message : String(error)}`);
    fresh.close();
    return 1;
  }
  try {
    applyMigration(steps, { from: writable, here: fresh, fromDir, hereDir: cwd, now });
    return 0;
  } catch (error) {
    err(`loom migrate: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    writable.close();
    fresh.close();
  }
}
