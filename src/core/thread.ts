// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * A thread: one approved issue on one target, from approval to `main`.
 *
 * A job is one attempt, a fix is a retry under another id, a land is one
 * branch. The thread is the thing that holds them together, and it is the
 * record the owner's approval is about.
 *
 * The type and its legal transitions are here. Nothing in this file reads a
 * clock or opens a store: every function is handed `now`, returns the next
 * thread or a named refusal, and never throws for a refusal.
 */

/** Every state a thread can be in. */
export const THREAD_STATES: readonly ThreadState[] = [
  "waiting",
  "ready",
  "running",
  "candidate",
  "landed",
  "parked",
];

export type ThreadState =
  | "waiting"
  | "ready"
  | "running"
  | "candidate"
  | "landed"
  | "parked";

/** The state a stored string names, or `undefined` if it names none. */
export function parseThreadState(text: string): ThreadState | undefined {
  return THREAD_STATES.find((state) => state === text);
}

/**
 * `landed` is terminal: the issue is on `main` and that is the end of the
 * thread. `parked` is not terminal in the same way: it leaves only by a
 * person's word (`release`), never by the loop.
 */
export function isThreadTerminal(state: ThreadState): boolean {
  return state === "landed";
}

/** The branch and head commit of the attempt a land is tried on. */
export interface ThreadCandidate {
  branch: string;
  head: string;
}

/** One approved issue on one target. */
export interface Thread {
  target: string;
  issue: string;
  /** The commit of the issue file the attempts are run from. */
  inputCommit: string;
  model: string;
  /** What the thread may spend, in micro-USD. */
  budgetMicroUsd: number;
  /** How many attempts the thread may have. */
  budgetAttempts: number;
  state: ThreadState;
  /** The job ids, in the order they were run. Never shrinks. */
  attempts: readonly string[];
  /** What the attempts cost, in micro-USD. Never falls. */
  spentMicroUsd: number;
  candidate: ThreadCandidate | null;
  landedCommit: string | null;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
}

/** What a caller supplies when a thread is opened. `createdAt` is handed in. */
export interface ThreadInput {
  target: string;
  issue: string;
  inputCommit: string;
  model: string;
  budgetMicroUsd: number;
  budgetAttempts: number;
  /** Where the thread starts; `waiting` when absent. */
  state?: ThreadState;
  reason?: string | null;
  createdAt: number;
}

/** The reasons a transition may refuse. None of them is an error. */
export type ThreadRefusalName =
  /** The transition is not available from the thread's state. */
  | "illegal"
  /** The thread is `parked`, and only a person's word leaves it. */
  | "parked"
  /** The thread ended on `main`; nothing moves it. */
  | "landed"
  /** The attempts budget would be passed. */
  | "attempts"
  /** The spend budget would be passed. */
  | "budget"
  /** A fact the transition needs is missing or malformed. */
  | "invalid";

/** A named refusal. `message` is the one line a person reads. */
export interface ThreadRefusal {
  ok: false;
  reason: ThreadRefusalName;
  message: string;
}

/** The next thread, or a named refusal. */
export type ThreadResult =
  | { ok: true; thread: Thread }
  | ThreadRefusal;

function refuse(reason: ThreadRefusalName, message: string): ThreadRefusal {
  return { ok: false, reason, message };
}

function move(
  thread: Thread,
  now: number,
  next: Partial<Thread>,
): ThreadResult {
  return { ok: true, thread: { ...thread, ...next, updatedAt: now } };
}

function whole(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function named(value: string): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * The gate every transition passes before it reads its own state: a thread
 * with a bad clock or a bad count is refused, not moved.
 */
function guard(thread: Thread, now: number): ThreadRefusal | undefined {
  if (!whole(now)) return refuse("invalid", `now must be a whole number of milliseconds, got ${now}`);
  if (!named(thread.target) || !named(thread.issue)) {
    return refuse("invalid", "a thread names a target and an issue");
  }
  if (!whole(thread.spentMicroUsd) || !whole(thread.budgetMicroUsd)) {
    return refuse("invalid", "spend and budget are whole micro-USD");
  }
  if (!whole(thread.budgetAttempts) || thread.budgetAttempts < 1) {
    return refuse("invalid", "a thread allows at least one attempt");
  }
  if (thread.attempts.length > thread.budgetAttempts) {
    return refuse("invalid", "a thread has more attempts than its budget allows");
  }
  return undefined;
}

/** The reason `next` may not start from `thread`, whatever its target. */
function blocked(thread: Thread): ThreadRefusal | undefined {
  if (thread.state === "landed") {
    return refuse("landed", `${thread.issue} landed at ${thread.landedCommit ?? "an unknown commit"}`);
  }
  if (thread.state === "parked") {
    return refuse("parked", `${thread.issue} is parked: ${thread.reason ?? "no reason recorded"}`);
  }
  return undefined;
}

function from(thread: Thread, expected: readonly ThreadState[]): ThreadRefusal | undefined {
  const stop = blocked(thread);
  if (stop !== undefined) return stop;
  if (!expected.includes(thread.state)) {
    return refuse(
      "illegal",
      `${thread.issue} cannot ${expected.join("/")} from ${thread.state}`,
    );
  }
  return undefined;
}

/* ------------------------------------------------------------------ *
 * The properties of a state. Every transition leaves these true.
 * ------------------------------------------------------------------ */

/**
 * The rules a thread satisfies by virtue of the state it is in: a landed
 * thread names its commit, a candidate names its head, a parked thread names
 * its reason. Returns the broken rule, or `undefined` when all hold.
 */
export function violates(thread: Thread): string | undefined {
  if (!THREAD_STATES.includes(thread.state)) return `unknown state ${String(thread.state)}`;
  if (thread.state === "landed" && !named(thread.landedCommit ?? "")) {
    return "a landed thread names its landed commit";
  }
  if (thread.state === "candidate") {
    if (thread.candidate === null) return "a candidate names its branch and head";
    if (!named(thread.candidate.branch) || !named(thread.candidate.head)) {
      return "a candidate names its branch and head";
    }
  }
  if (thread.state === "parked" && !named(thread.reason ?? "")) {
    return "a parked thread names its reason";
  }
  return undefined;
}

/* ------------------------------------------------------------------ *
 * The transitions. One function each; none of them passes a budget.
 * ------------------------------------------------------------------ */

/**
 * Open a thread. It starts `waiting`, or `ready` when the caller says the
 * issue's blockers have landed, or `parked` when the caller hands a reason.
 */
export function open(input: ThreadInput): ThreadResult {
  const thread: Thread = {
    target: input.target,
    issue: input.issue,
    inputCommit: input.inputCommit,
    model: input.model,
    budgetMicroUsd: input.budgetMicroUsd,
    budgetAttempts: input.budgetAttempts,
    state: input.state ?? "waiting",
    attempts: [],
    spentMicroUsd: 0,
    candidate: null,
    landedCommit: null,
    reason: input.reason ?? null,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
  const stop = guard(thread, input.createdAt);
  if (stop !== undefined) return stop;
  for (const field of ["inputCommit", "model"] as const) {
    if (!named(thread[field])) return refuse("invalid", `a thread names its ${field}`);
  }
  if (thread.state !== "waiting" && thread.state !== "ready" && thread.state !== "parked") {
    return refuse("illegal", `a thread opens waiting, ready or parked, not ${thread.state}`);
  }
  const broken = violates(thread);
  if (broken !== undefined) return refuse("invalid", broken);
  return { ok: true, thread };
}

/** `waiting` → `ready`: every blocker has landed. */
export function makeReady(thread: Thread, now: number): ThreadResult {
  const stop = guard(thread, now) ?? from(thread, ["waiting"]);
  if (stop !== undefined) return stop;
  return move(thread, now, { state: "ready", reason: null });
}

/** `ready` → `running`: the thread's next attempt is enqueued. */
export function start(thread: Thread, now: number, jobId: string, model?: string): ThreadResult {
  const stop = guard(thread, now) ?? from(thread, ["ready"]);
  if (stop !== undefined) return stop;
  if (!named(jobId)) return refuse("invalid", "an attempt names its job");
  if (thread.attempts.length >= thread.budgetAttempts) {
    return refuse(
      "attempts",
      `${thread.issue} has used ${thread.attempts.length} of ${thread.budgetAttempts} attempts`,
    );
  }
  if (thread.attempts.includes(jobId)) {
    return refuse("invalid", `job ${jobId} is already an attempt of ${thread.issue}`);
  }
  if (model !== undefined && !named(model)) {
    return refuse("invalid", "a model is a name");
  }
  return move(thread, now, {
    state: "running",
    attempts: [...thread.attempts, jobId],
    ...(model === undefined ? {} : { model }),
    candidate: null,
    reason: null,
  });
}

/**
 * `running` → `candidate`: the attempt reported a green branch and head.
 * The candidate is what a land is tried on, so a candidate without both is
 * refused.
 */
export function succeed(thread: Thread, now: number, candidate: ThreadCandidate): ThreadResult {
  const stop = guard(thread, now) ?? from(thread, ["running"]);
  if (stop !== undefined) return stop;
  if (!named(candidate?.branch ?? "") || !named(candidate?.head ?? "")) {
    return refuse("invalid", "a candidate names its branch and head commit");
  }
  return move(thread, now, {
    state: "candidate",
    candidate: { branch: candidate.branch, head: candidate.head },
    reason: null,
  });
}

/**
 * `running` → `ready`: the attempt ended without a candidate, and the thread
 * may try again. The spend the attempt reported is added either way.
 */
export function fail(thread: Thread, now: number, reason: string, spentMicroUsd = 0): ThreadResult {
  const stop = guard(thread, now) ?? from(thread, ["running"]);
  if (stop !== undefined) return stop;
  if (!named(reason)) return refuse("invalid", "a failure names its reason");
  if (!whole(spentMicroUsd)) {
    return refuse("invalid", `spend must be whole micro-USD, got ${spentMicroUsd}`);
  }
  const spent = thread.spentMicroUsd + spentMicroUsd;
  if (spent > thread.budgetMicroUsd) {
    return refuse(
      "budget",
      `${thread.issue} spent ${spent} of ${thread.budgetMicroUsd} micro-USD`,
    );
  }
  return move(thread, now, { state: "ready", candidate: null, reason, spentMicroUsd: spent });
}

/** `candidate` → `running`: the gate refused the candidate; the next attempt runs. */
export function retry(thread: Thread, now: number, reason: string): ThreadResult {
  const stop = guard(thread, now) ?? from(thread, ["candidate"]);
  if (stop !== undefined) return stop;
  if (!named(reason)) return refuse("invalid", "a retry names the gate's refusal");
  return move(thread, now, { state: "ready", candidate: null, reason });
}

/** `candidate` → `landed`: the tree passed and is on `main`. Terminal. */
export function land(thread: Thread, now: number, commit: string): ThreadResult {
  const stop = guard(thread, now) ?? from(thread, ["candidate"]);
  if (stop !== undefined) return stop;
  if (!named(commit)) return refuse("invalid", "a landing names the commit on main");
  return move(thread, now, {
    state: "landed",
    landedCommit: commit,
    reason: null,
  });
}

/**
 * → `parked`: something a run cannot settle. From `parked` this is a no-op
 * refusal rather than a second park.
 */
export function park(thread: Thread, now: number, reason: string): ThreadResult {
  const stop = guard(thread, now);
  if (stop !== undefined) return stop;
  if (thread.state === "landed") {
    return refuse("landed", `${thread.issue} landed at ${thread.landedCommit ?? "an unknown commit"}`);
  }
  if (!named(reason)) return refuse("invalid", "a park names its reason");
  if (thread.state === "parked") {
    return refuse("parked", `${thread.issue} is already parked: ${thread.reason ?? "no reason recorded"}`);
  }
  return move(thread, now, { state: "parked", reason });
}

/**
 * `parked` → `ready`: a person looked at it and said try again. The only way
 * out of `parked`, and it is never reached from the loop.
 */
export function release(thread: Thread, now: number, reason?: string): ThreadResult {
  const stop = guard(thread, now);
  if (stop !== undefined) return stop;
  if (thread.state === "landed") return blocked(thread) as ThreadRefusal;
  if (thread.state !== "parked") {
    return refuse("illegal", `${thread.issue} cannot be released from ${thread.state}`);
  }
  if (reason !== undefined && !named(reason)) {
    return refuse("invalid", "a release's reason is a line of text");
  }
  return move(thread, now, { state: "ready", reason: reason ?? null });
}

/**
 * → `landed` for a commit made outside the gate. The only way a thread land
 * without a candidate, so it takes the person's word as well as the commit.
 */
export function markLanded(thread: Thread, now: number, commit: string): ThreadResult {
  const stop = guard(thread, now);
  if (stop !== undefined) return stop;
  if (thread.state === "landed") {
    return refuse("landed", `${thread.issue} landed at ${thread.landedCommit ?? "an unknown commit"}`);
  }
  if (!named(commit)) return refuse("invalid", "a landing names the commit on main");
  return move(thread, now, {
    state: "landed",
    landedCommit: commit,
    candidate: thread.candidate,
    reason: null,
  });
}

/**
 * Add what an attempt cost. Every transition may carry spend; this one carries
 * spend alone, is refused when the budget would be passed, and never lets the
 * total fall.
 */
export function charge(thread: Thread, now: number, microUsd: number): ThreadResult {
  const stop = guard(thread, now) ?? blocked(thread);
  if (stop !== undefined) return stop;
  if (!whole(microUsd)) {
    return refuse("invalid", `spend must be whole micro-USD, got ${microUsd}`);
  }
  const spent = thread.spentMicroUsd + microUsd;
  if (spent > thread.budgetMicroUsd) {
    return refuse("budget", `${thread.issue} spent ${spent} of ${thread.budgetMicroUsd} micro-USD`);
  }
  if (spent === thread.spentMicroUsd) return { ok: true, thread };
  return move(thread, now, { spentMicroUsd: spent });
}
