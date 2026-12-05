// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * What a migration does with a thread, one row per status (`JOB-migrate-status`).
 *
 * A new version of loom goes into a new folder, beside the version that is
 * running, and the owner moves approved issues from the old install to the new
 * one. A thread that has landed is already on `main`, so the new install only
 * needs a copy of it. A thread that has not started moves. A thread whose work
 * has started finishes in the install where the work started.
 *
 * The switch has no `default` branch: a seventh status has no row, and `tsc`
 * refuses it rather than this file guessing.
 */

import type { Thread, ThreadState } from "./thread.ts";

export type MigrationAction = "copy" | "move" | "leave" | "already-here";

export function actionForState(state: ThreadState): MigrationAction {
  switch (state) {
    case "landed":
      return "copy";
    case "waiting":
    case "ready":
    case "parked":
      return "move";
    case "running":
    case "candidate":
      return "leave";
  }
}

/** One thread of the old install, and what the migration does with it. */
export interface MigrationStep {
  thread: Thread;
  action: MigrationAction;
}

/**
 * The steps that migrate `from`'s threads into the install that holds `here`
 * (`JOB-migrate-plan`). One step per thread, in the order of `from`. With
 * `repo`, only the threads of that target are planned. A thread the new
 * install already holds is `already-here`; every other thread takes the
 * action its status names. Neither array and no thread is changed.
 */
export function planMigration(
  from: readonly Thread[],
  here: readonly Thread[],
  repo?: string,
): MigrationStep[] {
  const held = new Set(here.map((thread) => `${thread.target}\u0000${thread.issue}`));
  const steps: MigrationStep[] = [];
  for (const thread of from) {
    if (repo !== undefined && thread.target !== repo) continue;
    const action = held.has(`${thread.target}\u0000${thread.issue}`)
      ? "already-here"
      : actionForState(thread.state);
    steps.push({ thread, action });
  }
  return steps;
}
