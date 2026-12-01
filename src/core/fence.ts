// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The fence: a monotonic integer that identifies one attempt, not a job.
 *
 * Pure arithmetic and one comparison. The fence is the invariant every write
 * a worker makes is judged by, so this module has no clock and no IO.
 */

/**
 * The fence advances on every change of custody: each claim and each reap.
 *
 * Monotonic and never reused, so "the fence I was given" identifies an
 * attempt, not a job.
 */
export function nextFence(current: number): number {
  return current + 1;
}

/**
 * A write is allowed only when the fence it presents is the job's current
 * fence. A stale worker presents a smaller one and is refused.
 */
export function fenceOk(expected: number, presented: number): boolean {
  return expected === presented;
}
