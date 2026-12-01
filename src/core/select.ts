// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * Selection: which queued job to run next, given what is leased right now.
 *
 * Selection reads a snapshot and decides; taking custody is the store's
 * transaction. The order here is total, so the choice does not depend on how
 * the caller happened to sort its rows.
 */

import { expired } from "./expiry.ts";
import { isClaimable } from "./states.ts";
import type { Job, Lease, Limits } from "./states.ts";

/**
 * Which job to run next, given everything queued and everything leased.
 *
 * Order is priority descending, then age ascending, then id ascending, so the
 * choice is total and does not depend on how the caller happened to sort.
 * Returns `undefined` when nothing is claimable or every repository is at its
 * cap.
 */
export function pick(
  queued: readonly Job[],
  leases: readonly Lease[],
  limits: Limits,
  now: number,
): Job | undefined {
  const running = new Map<string, number>();
  for (const lease of leases) {
    if (expired(lease, now)) continue;
    running.set(lease.repo, (running.get(lease.repo) ?? 0) + 1);
  }

  const eligible = queued.filter(
    (job) =>
      isClaimable(job.state) &&
      job.attempts < job.maxAttempts &&
      (running.get(job.repo) ?? 0) < limits.maxPerRepo,
  );

  eligible.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.createdAt - b.createdAt ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  return eligible[0];
}
