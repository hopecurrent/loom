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

import type { ThreadState } from "./thread.ts";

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
