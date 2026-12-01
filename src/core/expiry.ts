// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * Expiry: when a lease stops being custody, and how a live one is renewed.
 *
 * The boundary is the point. At `until` the fleet may already be handing the
 * job on, so a heartbeat exactly at `until` is too late. Every function takes
 * `now`; none of them reads a clock.
 */

import type { Lease } from "./states.ts";

/**
 * A lease is dead once `now` reaches `until`. The boundary is inclusive: at
 * `until` the fleet may already be handing the job on, so a heartbeat at
 * exactly `until` is too late.
 */
export function expired(lease: Lease, now: number): boolean {
  return now >= lease.until;
}

/**
 * A heartbeat moves the deadline to `now + ttl`, and is accepted only while
 * the lease is still live. It never changes the fence: a renewal is the same
 * attempt, and expiry is the only thing that ends one.
 *
 * Returns the renewed lease, or `undefined` when the heartbeat is too late.
 */
export function heartbeat(
  lease: Lease,
  now: number,
  ttlMs: number,
): Lease | undefined {
  if (expired(lease, now)) return undefined;
  return { ...lease, until: now + ttlMs };
}

/** The leases the fleet must take back: every one whose time ran out. */
export function reapable(leases: readonly Lease[], now: number): Lease[] {
  return leases.filter((lease) => expired(lease, now));
}
