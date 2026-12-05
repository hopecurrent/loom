// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * A migration plan as lines of text (`JOB-migrate-lines`).
 *
 * `planMigration` returns the steps a migration takes; this file turns those
 * steps into what the owner reads: one line per step, in order, and a last line
 * that counts what the plan does with each action. With `dryRun` the lines read
 * as what would happen, and nothing else changes.
 */

import type { MigrationAction, MigrationStep } from "./core/index.ts";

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
