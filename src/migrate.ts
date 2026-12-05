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

import type { MigrationAction, MigrationStep } from "./core/index.ts";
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
