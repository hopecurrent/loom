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
 * when the job would not report the spend the cap counts.
 *
 * Liveness and the runner are answered too: a lease past its deadline is
 * reaped, and an attempt that failed for `configuration` or `over-budget`
 * parks its thread, because neither is something another attempt settles.
 *
 * The gate, canon and evidence are answered too: a candidate the gate refused
 * on the candidate's own account — red checks, a policy diff, a conflict — is
 * retried as the thread's next attempt, with the refusal in the reason; and a
 * green run that names no candidate parks its thread, because there is nothing
 * for the gate to test.
 *
 * The last three signals are here: a candidate the gate has not tried at this
 * `main` gives one `land`, for the oldest candidate there is; a landed thread
 * that still has a worktree gives `remove-worktree`; and an issue that lost its
 * approval gives `cancel` for its live attempt and `park` for its thread.
 */

import { expired } from "./expiry.ts";
import { isTerminal } from "./states.ts";
import type { Job, Lease } from "./states.ts";
import type { Thread } from "./thread.ts";

/**
 * The sentence a withdrawal writes on the thread it parks (`loom withdraw`,
 * 0092). A thread the tick's approved list leaves out, and whose park carries
 * this sentence, is one the owner took back.
 */
export const NO_LONGER_APPROVED = "is no longer approved";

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
  /**
   * The lander's record for this target: every land it has tried, and how each
   * ended. Empty when none was read, which is the same as nothing tried.
   */
  lands?: readonly LandView[];
}

/** One land the lander tried, as its record returns it. */
export interface LandView {
  /** The commit of `main` the candidate was offered on. */
  base: string;
  /** The branch that was offered. */
  branch: string;
  /** The head that was offered. */
  head: string;
  /** Whether the land happened. A refused land is tried again; one that landed is not. */
  landed: boolean;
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

/**
 * The reasons a run gives when another attempt by the same agent cannot help:
 * a deployment that names nothing, or a cap the run passed. Both park the
 * thread, and neither is retried.
 */
const RUNNER_STOPS: readonly string[] = ["configuration", "over-budget"];

/**
 * The leases past their deadline, one `reap` each.
 *
 * A lease on a job that has already ended is left alone: the attempt is over,
 * so the lease is a row the store's own reap took back, and reaping it again
 * would say a run is still being waited on when none is. Expiry is inclusive,
 * so a lease at `until` is reaped.
 */
function reaps(view: View, now: number): Action[] {
  const actions: Action[] = [];
  for (const lease of view.leases) {
    if (!expired(lease, now)) continue;
    const job = view.jobs.find((found) => found.id === lease.jobId);
    if (job === undefined || isTerminal(job.state)) continue;
    actions.push({
      kind: "reap",
      job: lease.jobId,
      reason: `${lease.jobId} held by ${lease.worker} was not held by ${lease.until}`,
    });
  }
  return actions;
}

/**
 * The reasons the thread's finished attempts failed for that end it. A job
 * records no reason of its own, so the thread's own `reason` is what the last
 * result wrote; an attempt that is still live has no result yet.
 */
function runnerStops(thread: Thread, view: View): string[] {
  const jobs = new Map(view.jobs.map((job) => [job.id, job]));
  const ended = thread.attempts.some((id) => {
    const job = jobs.get(id);
    return job !== undefined && job.state === "failed";
  });
  if (!ended) return [];
  const reason = thread.reason ?? "";
  return RUNNER_STOPS.includes(reason) ? [reason] : [];
}

/**
 * The gate's refusals that are the candidate's own account, and so the next
 * attempt's: red checks and a policy diff. The lander writes each as the whole
 * reason (`src/land.ts`), and a conflict as the files it stopped on.
 */
const GATE_REFUSALS: readonly string[] = ["checks-failed", "policy"];

/** The files a conflict refusal names, after the lander's line. */
const CONFLICT_FILES = /conflicts in: (.+)$/;

/**
 * The files a conflict refusal stopped on. The lander writes the sentence and
 * the files, so the files are the line minus the sentence and the full stop
 * a caller may add after them.
 */
function conflictFiles(reason: string): string {
  const named = CONFLICT_FILES.exec(reason)?.[1] ?? "";
  return named.trim().replace(/[.;]+$/, "").trim();
}

/**
 * The gate's refusal of a thread's candidate, as the line its next attempt
 * carries; `undefined` for any other reason, including the land's refusals no
 * attempt settles (a lock, a moved base, a missing branch).
 */
function gateRefusal(reason: string): string | undefined {
  if (GATE_REFUSALS.includes(reason)) return reason;
  const named = conflictFiles(reason);
  if (named === undefined || named === "") return undefined;
  return `a conflict in ${named}`;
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
 * Every blocker has landed on the target. A blocker that has not landed is not
 * one that landed, whatever state its thread holds and whether the owner's
 * approval still covers it: an issue that lost its approval never lands, so it
 * holds the issue behind it, and `no enqueue without an approved issue` holds
 * for the chain, not only for the issue being started.
 */
function blockersLanded(view: View, target: string, blockedBy: readonly string[]): boolean {
  return blockedBy.every((id) => {
    const thread = threadFor(view, target, id);
    // A landed thread is work that is on `main`, whatever the approved list
    // says: the list holds the threads still in the loop
    // (`JOB-approved-from-store`), and the land is the owner's word.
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

/** The lander's last try of one branch and head on one `main`. */
function lastLand(view: View, branch: string, head: string, main: string): LandView | undefined {
  const lands = view.lands ?? [];
  for (let at = lands.length - 1; at >= 0; at -= 1) {
    const land = lands[at];
    if (land !== undefined && land.branch === branch && land.head === head && land.base === main) {
      return land;
    }
  }
  return undefined;
}

/**
 * A thread the owner's approval no longer covers. The approved issues are the
 * whole of what may be worked, so a thread whose issue is not among them is
 * one a person took back, or one that already landed. The approval is read from
 * the owner's word (`src/approved.ts`), which is the one thing that takes a
 * thread out of the loop.
 *
 * A landed thread is left out of the tick's list because the work is on `main`
 * (`JOB-approved-from-store`), and it is never withdrawn. A parked thread is
 * out of the loop already, and the park is where a withdrawal is written
 * (`loom withdraw`); a parked thread is withdrawn when that is its reason.
 */
function withdrawn(view: View, thread: Thread): boolean {
  const listed = view.approved.some(
    (issue) => issue.target === thread.target && issue.id === thread.issue,
  );
  if (listed) return false;
  // A landed thread is left out of the list because its work is on `main`
  // (`JOB-approved-from-store`), not because the owner took it back.
  if (thread.state === "landed") return false;
  // A parked thread is the one shape that says the withdrawal itself: `loom
  // withdraw` parks it with this sentence (`JOB-withdraw`).
  if (thread.state === "parked") return (thread.reason ?? "").includes(NO_LONGER_APPROVED);
  return true;
}

/**
 * An issue that lost its approval: its live attempt is cancelled, and the
 * thread is parked with that reason. A thread that landed stays landed — the
 * commit is on `main` and nothing here takes it back — and a parked thread is
 * already out of the loop.
 */
function withdrawnActions(view: View, thread: Thread): Action[] {
  if (thread.state === "landed" || thread.state === "parked") return [];
  const reason = `${thread.issue} is no longer approved`;
  const live = liveJob(thread, view);
  return [
    ...(live === undefined
      ? []
      : [{
          kind: "cancel" as const,
          target: thread.target,
          issue: thread.issue,
          job: live.id,
          reason,
        }]),
    { kind: "park" as const, target: thread.target, issue: thread.issue, reason },
  ];
}

/**
 * A `landed` thread whose worktree is still on disk: the worktree goes. The
 * log and the ledger row stay; only the directory does.
 */
function worktreeActions(view: View, thread: Thread): Action[] {
  return (view.worktrees ?? [])
    .filter((worktree) => thread.attempts.includes(worktree.job))
    .map((worktree) => ({
      kind: "remove-worktree" as const,
      target: thread.target,
      issue: thread.issue,
      job: worktree.job,
      path: worktree.path,
      reason: `${thread.issue} landed at ${thread.landedCommit ?? "an unknown commit"} and its worktree is still there`,
    }));
}

/**
 * The candidate the gate offers next: the oldest candidate whose head it has
 * not tried on this `main`.
 *
 * A candidate whose head the gate refused on this `main` has had its try, and
 * the refusal reads as the retry its thread's next attempt (`candidateActions`).
 * A candidate whose head is the `main` it stands on is already on it. A land
 * that happened is never tried again, which is the one rule that keeps an
 * issue from landing twice.
 *
 * One call lands at most one candidate: the first, by the time the thread
 * first became a candidate. Landing is serial per target, so the next tick,
 * with the new `main`, is where the next one is offered.
 */
function lands(view: View): Action[] {
  const offered = [...view.threads]
    .filter((thread) => {
      if (thread.state !== "candidate" || thread.candidate === null) return false;
      if (withdrawn(view, thread)) return false;
      const { branch, head } = thread.candidate;
      if (head === view.main) return false;
      if (view.lands?.some((land) => land.landed && land.branch === branch && land.head === head)) {
        return false;
      }
      return lastLand(view, branch, head, view.main) === undefined;
    })
    .sort((a, b) => a.updatedAt - b.updatedAt || (a.issue < b.issue ? -1 : a.issue > b.issue ? 1 : 0));
  const oldest = offered[0];
  if (oldest === undefined || oldest.candidate === null) return [];
  const { branch, head } = oldest.candidate;
  return [
    {
      kind: "land",
      target: oldest.target,
      issue: oldest.issue,
      branch,
      head,
      reason: `${oldest.issue} offers ${branch} at ${head} on ${view.main}`,
    },
  ];
}

/**
 * What the one thread for this issue gives, when the thread exists.
 *
 * A `landed` thread is done and a `parked` one waits on a person's word, so
 * neither gives an action here; `decide` reads a landed thread again for the
 * worktree it left. A thread that reached its budget is parked, whichever
 * state it is in: a live attempt
 * is not cancelled here, because its result is what says what it cost. A
 * `waiting` thread is started once its blockers have landed, exactly as a
 * `ready` one is (`JOB-waiting-starts`).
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
  const stops = runnerStops(thread, view);
  if (stops.length > 0) {
    return [
      {
        kind: "park",
        target: thread.target,
        issue: thread.issue,
        reason: `${thread.issue} failed with the reason ${stops[0]}; no retry settles it`,
      },
    ];
  }
  // A `waiting` thread starts once its blockers have landed
  // (`JOB-waiting-starts`): the move to `ready` is the tick's, in
  // `enqueueAttempt`, and the limits below hold it as they hold a `ready` one.
  if (!blockersLanded(view, issue.target, issue.blockedBy)) return [];

  // A thread that is not `ready` or `waiting` and has no live attempt — a run
  // already out, a candidate the gate has not tried, or one it refused — is
  // read below; no start may pass it here.
  const live = liveJob(thread, view);
  if (thread.state !== "ready" && thread.state !== "waiting" && live === undefined) {
    return candidateActions(view, thread);
  }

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
      thread.state === "waiting"
        ? `${thread.issue} is waiting on ${thread.target}, its blockers have landed, and no attempt is live`
        : `${thread.issue} is ready on ${thread.target} and no attempt is live`,
    ),
  ];
}

/**
 * What a candidate gives when the land does not answer it: the next attempt
 * when the gate refused the candidate on its own account, and a park when the
 * run named nothing for the gate to test.
 *
 * The two are told apart by the thread. A refused run leaves the thread
 * `running` with the runner's line for a reason; a refused land leaves it a
 * `candidate` with the refusal for a reason; and a run that went green and
 * named no candidate leaves it `running` with no candidate, since only a
 * result moves it.
 */
function candidateActions(view: View, thread: Thread): Action[] {
  // The run went green and the thread names no branch and head, so nothing was
  // offered to the gate. Another attempt is not the answer: the run cannot say
  // what it produced, so a person has to look.
  if (thread.state === "running" && thread.candidate === null) {
    const last = thread.attempts.at(-1);
    const job = view.jobs.find((found) => found.id === last);
    // The attempt is still out, or it did not go green: no candidate was due.
    if (job === undefined || job.state !== "succeeded") return [];
    // A job that names a candidate finished after this pass read it. The next
    // pass records the candidate on the thread through `settleCandidates`.
    if (job.candidate !== null) return [];
    return [
      {
        kind: "park",
        target: thread.target,
        issue: thread.issue,
        reason: `${thread.issue} succeeded with no candidate; there is nothing for the gate to test`,
      },
    ];
  }
  if (thread.state !== "candidate") return [];

  const refused = gateRefusal(thread.reason ?? "");
  if (refused === undefined) return [];
  if (!mayStart(view, thread)) return [];
  const attempt = thread.attempts.length + 1;
  // The attempt's id is the next number, so a job already written under it
  // would be the same attempt: there is nothing new to start.
  if (view.jobs.some((found) => found.id === `${thread.issue}-${attempt}`)) return [];
  return [
    enqueue(
      thread,
      attempt,
      `${thread.issue} was refused by the gate for ${refused}; run its next attempt`,
    ),
  ];
}

/**
 * What to do next, given one view and the time.
 *
 * A pure function of `(view, now)`: it reads the approved issues, the threads,
 * the jobs and the leases, and returns the actions the next tick applies.
 * Nothing is applied here, and no rule reads the clock: `now` is the caller's,
 * and expiry is decided against it.
 *
 * The lease reaps come first: a lease past its deadline is custody the fleet
 * has already lost, whatever the threads say about their attempts.
 *
 * Then the approved issues, one thread each. Then the threads whose issue is
 * no longer approved: a person took the work back, so its live attempt is
 * cancelled and its thread is parked, whatever its blockers said. A landed
 * thread's worktree goes last, and the one land is given separately, because
 * it answers every candidate at once: the oldest is offered, and the next tick
 * offers the next one on the `main` the land left behind.
 */
export function decide(view: View, now: number): Action[] {
  return [
    ...reaps(view, now),
    ...view.approved.flatMap((issue) => threadActions(view, issue)),
    ...view.threads
      .filter((thread) => withdrawn(view, thread))
      .flatMap((thread) => withdrawnActions(view, thread)),
    ...view.threads
      .filter((thread) => thread.state === "landed")
      .flatMap((thread) => worktreeActions(view, thread)),
    ...lands(view),
  ];
}
