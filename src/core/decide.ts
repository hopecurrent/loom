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
 * Three signals are answered here: an approved issue with no thread opens one
 * (intent), and a thread whose blockers have all landed is enqueued when it
 * has no live attempt. When an issue file moves, the thread's one live attempt
 * is cancelled before the next one is enqueued from the new commit. A thread
 * that reached its budget (spend or attempts) is parked with the number in the
 * reason, and no `enqueue` is given once the day's spend reached its cap, or
 * when the job would not report the spend the cap counts. The remaining
 * signals are 0059 to 0061, one branch each.
 */

import { isTerminal } from "./states.ts";
import type { Job, Lease } from "./states.ts";
import type { Thread } from "./thread.ts";

/** An issue the owner approved, as the `Approved` port returns it. */
export interface ApprovedView {
  /** The issue's id. */
  id: string;
  /** The repository the issue is worked in. */
  target: string;
  /** The task file's path, relative to the target repository. */
  task: string;
  /** The ids this issue waits on. */
  blockedBy: readonly string[];
  /** The issue's priority; 0 when it states none. */
  priority: number;
  /** The commit of the issue file the thread starts from. */
  commit: string;
  /** The model a thread opened for this issue runs. */
  model: string;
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
  /**
   * What the day may cost, in micro-USD. A cap of `0` means nothing more may
   * be started today.
   */
  dayCapMicroUsd: number;
  /**
   * The models an `enqueue` may name. Empty means no model is allowed, so no
   * `enqueue` is given.
   */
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
 * A thread's live attempt: the first job it names that has no terminal state.
 * A thread names at most one live job at a time — `start` moves it to
 * `running`, and only a result moves it back — so the first is the only one.
 */
function liveJob(thread: Thread, view: View): Job | undefined {
  const jobs = new Map(view.jobs.map((job) => [job.id, job]));
  for (const id of thread.attempts) {
    const job = jobs.get(id);
    if (job !== undefined && !isTerminal(job.state)) return job;
  }
  return undefined;
}

/** The thread for one issue on one target, or `undefined` when there is none. */
function threadFor(view: View, target: string, issue: string): Thread | undefined {
  return view.threads.find((thread) => thread.target === target && thread.issue === issue);
}

/**
 * The budgets the thread has reached, as the lines its park repeats. An
 * attempt that has not reported its spend is not counted: loom never
 * estimates, so the attempt's cost shows up when its result does.
 */
function reached(thread: Thread): string[] {
  const lines: string[] = [];
  const attempts = thread.attempts.length;
  if (attempts >= thread.budgetAttempts) {
    lines.push(`${thread.issue} used ${attempts} of ${thread.budgetAttempts} attempts`);
  }
  if (thread.spentMicroUsd >= thread.budgetMicroUsd) {
    lines.push(
      `${thread.issue} spent ${thread.spentMicroUsd} of ${thread.budgetMicroUsd} micro-USD`,
    );
  }
  return lines;
}

/**
 * Whether a new attempt is allowed at all. The day's cap is read first, so a
 * view at its cap gives no `enqueue` for any thread, and an attempt started
 * under a cap is one the cap counts: a thread with no spend budget would
 * report a spend the day's sum cannot hold.
 *
 * A model the view does not allow is refused, in the same place: an `enqueue`
 * names the thread's model, so a thread whose model is not allowed is never
 * started. `open-thread` is not held to the list, because 0063 is where the
 * job's model is checked.
 */
function mayStart(view: View, thread: Thread): boolean {
  if (view.spentTodayMicroUsd >= view.dayCapMicroUsd) return false;
  if (thread.budgetMicroUsd === 0) return false;
  return view.models.includes(thread.model);
}

/**
 * Every blocker has landed on the target, and is still approved.
 *
 * The approval is read with the blockers, so a blocker that lost its approval
 * does not open the thread behind it: no `enqueue` without an approved issue
 * holds for the chain, not only for the issue being started.
 */
function blockersLanded(view: View, target: string, blockedBy: readonly string[]): boolean {
  const approved = new Set(view.approved.map((issue) => issue.id));
  return blockedBy.every((id) => {
    if (!approved.has(id)) return false;
    const thread = threadFor(view, target, id);
    return thread !== undefined && thread.state === "landed";
  });
}

/** An approved issue with no thread: the thread is opened from this commit. */
function openThread(target: string, issue: ApprovedView): Action {
  return {
    kind: "open-thread",
    target,
    issue: issue.id,
    inputCommit: issue.commit,
    model: issue.model,
    reason: `${issue.id} is approved on ${target} and has no thread`,
  };
}

/**
 * The next attempt. Its job id names the attempt's number, so a re-decided
 * view names the same job and the store's refusal of a second one is not
 * reached; a job already written under that id would be the same attempt.
 */
function enqueue(thread: Thread, attempt: number, reason: string): Action {
  const job = `${thread.issue}-${attempt}`;
  return {
    kind: "enqueue",
    target: thread.target,
    issue: thread.issue,
    job,
    model: thread.model,
    reason,
  };
}

/**
 * What the one thread for this issue gives, when the thread exists.
 *
 * A `landed` thread is done and a `parked` one waits on a person's word, so
 * neither gives an action. A thread that reached its budget is parked,
 * whichever state it is in: a live attempt is not cancelled here, because its
 * result is what says what it cost. A `waiting` thread has not been made ready
 * yet: `makeReady` is what starts the first attempt, not `decide`.
 */
function threadActions(view: View, issue: ApprovedView): Action[] {
  const thread = threadFor(view, issue.target, issue.id);
  if (thread === undefined) return [openThread(issue.target, issue)];
  if (thread.state === "landed" || thread.state === "parked") return [];
  // The budget is answered before anything that would start a run: a thread
  // that has used its attempts or its spend is parked, and park is terminal
  // until a person releases it.
  const budgets = reached(thread);
  if (budgets.length > 0) {
    return [
      {
        kind: "park",
        target: thread.target,
        issue: thread.issue,
        reason: budgets.join("; "),
      },
    ];
  }
  if (thread.state === "waiting") return [];
  if (!blockersLanded(view, issue.target, issue.blockedBy)) return [];

  // A thread that is not `ready` and has no live attempt — a run already out,
  // or a candidate the gate has not tried — gives nothing here. Its own signal
  // is 0059's or 0060's, and no start may pass it.
  const live = liveJob(thread, view);
  if (thread.state !== "ready" && live === undefined) return [];

  if (thread.inputCommit !== issue.commit) {
    // The issue file moved. The live attempt runs from the old commit, so its
    // result is about a brief nobody accepted: cancel it, and the thread goes
    // back to `ready`; then start the next attempt from the commit the owner
    // approved.
    return [
      ...(live === undefined
        ? []
        : [{
            kind: "cancel" as const,
            target: thread.target,
            issue: thread.issue,
            job: live.id,
            reason: `${thread.issue} moved from ${thread.inputCommit} to ${issue.commit}`,
          }]),
      ...(mayStart(view, thread)
        ? [enqueue(
            thread,
            thread.attempts.length + 1,
            `${thread.issue} changed at ${issue.commit}; run its brief from there`,
          )]
        : []),
    ];
  }

  // A run is live, so the thread is not started again.
  if (live !== undefined) return [];
  // The attempt's id is the next number, so a job already written under it
  // would be the same attempt: there is nothing new to start.
  if (view.jobs.some((job) => job.id === `${thread.issue}-${thread.attempts.length + 1}`)) {
    return [];
  }
  if (!mayStart(view, thread)) return [];
  return [
    enqueue(
      thread,
      thread.attempts.length + 1,
      `${thread.issue} is ready on ${thread.target} and no attempt is live`,
    ),
  ];
}

/**
 * What to do next, given one view and the time.
 *
 * A pure function of `(view, now)`: it reads the approved issues, the threads
 * and the jobs, and returns the actions the next tick applies. Nothing is
 * applied here, and no rule reads the clock; `now` is in the signature for the
 * signals that need it (0059), not for these.
 */
export function decide(view: View, now: number): Action[] {
  void now;
  return view.approved.flatMap((issue) => threadActions(view, issue));
}
