// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The states a job moves through, and the records the rules in this directory
 * reason about. Pure data and pure predicates: nothing here reads a clock,
 * opens a file, or talks to a socket.
 *
 * Ported from `crates/loom-core/src/lib.rs`, which is the specification. The
 * Rust names are snake_case and the fields are the same facts; only the
 * spelling follows TypeScript.
 */

/** How long a claim holds before the fleet may hand the job to someone else. */
export const DEFAULT_TTL_MS = 120_000;

/** How many times a job may be claimed before the fleet stops trying. */
export const DEFAULT_MAX_ATTEMPTS = 2;

/**
 * How many jobs one repository may have running at once, by default.
 *
 * A cap per repository keeps one busy repo from starving the others on a
 * shared box, and keeps the merge queue from being flooded by a single burst.
 */
export const DEFAULT_MAX_PER_REPO = 4;

/** Every state a job can be in, in the order the Rust enum declares them. */
export const STATES: readonly State[] = [
  "queued",
  "leased",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "lost",
];

export type State =
  | "queued"
  | "leased"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "lost";

/** The state a stored string names, or `undefined` if it names none. */
export function parseState(text: string): State | undefined {
  return STATES.find((state) => state === text);
}

/** A job in a terminal state is never claimed and never reaped again. */
export function isTerminal(state: State): boolean {
  return (
    state === "succeeded" ||
    state === "failed" ||
    state === "cancelled" ||
    state === "lost"
  );
}

/** Only a queued job may be claimed. */
export function isClaimable(state: State): boolean {
  return state === "queued";
}

/** A job a worker may still report on: it has a live custody claim. */
export function holdsCustody(state: State): boolean {
  return state === "leased" || state === "running";
}

/**
 * One unit of work handed to one worker.
 *
 * A job names *where* it runs (`repo`, `base`), *what* it runs (`agent`,
 * `task`), and nothing about whether the work is any good. Loom carries
 * execution facts; the gate carries the verdict.
 *
 * `inputCommit` is the commit the task file is read from. When it is set,
 * `task` is a path inside `repo` and the runner reads the brief from the
 * worktree at that commit, not from the caller's checkout as it stands. When it
 * is `null` the path is read where it is, which is the rule older callers rely
 * on.
 *
 * `model` is the model the job runs on. When it is set the worker runs that
 * model, and the usage the run reports must name it; when it is `null` the
 * worker runs `LOOM_MODEL`, which is the rule older callers rely on. A model is
 * a deployment fact, so the worker still refuses one outside
 * `LOOM_MODELS_ALLOWED`.
 */
export interface Job {
  id: string;
  source: string;
  repo: string;
  base: string;
  task: string;
  inputCommit: string | null;
  model: string | null;
  agent: string;
  priority: number;
  attempts: number;
  maxAttempts: number;
  fence: number;
  /**
   * The branch and head a green result offers the gate. A result that says
   * `succeeded` names both; before it does, and for a run that is still out,
   * both are `null`. A red result names nothing.
   */
  candidate: JobCandidate | null;
  state: State;
  createdAt: number;
  updatedAt: number;
}

/**
 * The claim a worker holds on one job.
 *
 * The lease is the only thing that lets a worker write. It carries the fence
 * it was granted, so a worker whose lease expired and whose job was handed to
 * someone else cannot come back later and overwrite the newer attempt.
 */
export interface Lease {
  jobId: string;
  worker: string;
  fence: number;
  until: number;
  repo: string;
}

/**
 * What a green run produced, for the gate to test: the branch it committed on
 * and the head that branch holds. The runner reads the head when the run ends,
 * so the gate tests the commit the run left rather than whatever the branch
 * points at by the time the lander arrives.
 */
export interface JobCandidate {
  branch: string;
  head: string;
}

export interface Limits {
  maxPerRepo: number;
}

export const DEFAULT_LIMITS: Limits = { maxPerRepo: DEFAULT_MAX_PER_REPO };
