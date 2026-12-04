// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * `decide`: what the next tick does, read from one view of the stores.
 *
 * The canonization loop (`spec/docs/15`) lists the signals that decide what
 * happens to a piece of work. This file holds the shape of the whole answer:
 * what a caller hands in (`View`), what comes back (`Action`), and the one
 * function that reads the first into the second.
 *
 * It imports nothing outside this directory, reads no clock, calls no store,
 * no git, and no network. The caller builds the view and passes `now`; the
 * function is a pure function of the two, so two calls with the same view
 * return the same actions.
 *
 * No signal lives here yet. 0057 to 0061 add them, one branch each, and this
 * function grows with them.
 */

import type { Job, Lease } from "./states.ts";
import type { Thread } from "./thread.ts";

/** An issue the owner approved, as the `Approved` port returns it. */
export interface ApprovedView {
  /** The issue's id. */
  id: string;
  /** The task file's path, relative to the target repository. */
  task: string;
  /** The ids this issue waits on. */
  blockedBy: readonly string[];
  /** The issue's priority; 0 when it states none. */
  priority: number;
  /** The commit of the issue file the thread starts from. */
  commit: string;
}

/** A worktree a run left behind. */
export interface WorktreeView {
  /** The job the worktree belongs to. */
  job: string;
  /** The directory, as the caller names it. */
  path: string;
}

/**
 * Everything one decision is made from: the approved issues, the threads, the
 * jobs and leases, where `main` is, and the day's limits.
 */
export interface View {
  /** The approved issues for one target, in id order. */
  approved: readonly ApprovedView[];
  /** The threads for that target (0046). */
  threads: readonly Thread[];
  /** The broker's jobs for those threads. */
  jobs: readonly Job[];
  /** The broker's leases for those jobs. */
  leases: readonly Lease[];
  /** The target's current `main` commit. */
  main: string;
  /** What the day has cost so far, in micro-USD. */
  spentTodayMicroUsd: number;
  /** What the day may cost, in micro-USD. */
  dayCapMicroUsd: number;
  /** The models an `enqueue` may name. */
  models: readonly string[];
  /** The worktrees on disk. Empty when none were read. */
  worktrees?: readonly WorktreeView[];
}

/** The kinds of action `decide` may return. */
export const ACTION_KINDS: readonly Action["kind"][] = [
  "open-thread",
  "enqueue",
  "cancel",
  "reap",
  "land",
  "park",
  "remove-worktree",
  "notify",
];

/**
 * One thing to do, with the ids it needs and the one line a person reads.
 *
 * An action asks; it does not act. The tick applies each one in its own
 * transaction, so an action that is stale by then is refused there by the
 * fence, not here.
 */
export type Action =
  | { kind: "open-thread"; target: string; issue: string; inputCommit: string; model: string; reason: string }
  | { kind: "enqueue"; target: string; issue: string; job: string; model: string; reason: string }
  | { kind: "cancel"; target: string; issue: string; job: string; reason: string }
  | { kind: "reap"; job: string; reason: string }
  | { kind: "land"; target: string; issue: string; branch: string; head: string; reason: string }
  | { kind: "park"; target: string; issue: string; reason: string }
  | { kind: "remove-worktree"; target: string; issue: string; job: string; path: string; reason: string }
  | { kind: "notify"; target: string; issue: string; subject: string; reason: string };

/**
 * What to do next, given one view and the time.
 *
 * No signal is answered yet, so no action is returned. The signature is the
 * contract the signals are added behind: a pure function of `(view, now)`.
 */
export function decide(view: View, now: number): Action[] {
  // No signal reads the view yet; `0057` is the first that does.
  void view;
  void now;
  return [];
}
