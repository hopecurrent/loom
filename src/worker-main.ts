// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The worker program's entry: claim one job, run it, report it.
 *
 * `loom` has no `run` verb. A worker is its own program, `bin/loom-worker`, and
 * this is its body: the runner module, called with the worker's arguments. The
 * store, the worktrees, the logs, the per-run homes and the ledger are under
 * the directory it is started in.
 */

import { runnerCommand } from "./runner.ts";

process.exit(await runnerCommand(process.argv.slice(2)));
