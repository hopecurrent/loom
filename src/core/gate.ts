// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The gate's own states and the one rule that makes a stale green harmless.
 *
 * Loom records; it does not judge: this decides what to do with a
 * candidate, never whether the work is any good. Pure, with no clock.
 */

export const CANDIDATE_STATES: readonly CandidateState[] = [
  "queued",
  "testing",
  "passed",
  "landed",
  "rejected",
];

export type CandidateState =
  | "queued"
  | "testing"
  | "passed"
  | "landed"
  | "rejected";

/** The candidate state a stored string names, or `undefined` if none. */
export function parseCandidateState(text: string): CandidateState | undefined {
  return CANDIDATE_STATES.find((state) => state === text);
}

export function candidateIsTerminal(state: CandidateState): boolean {
  return state === "landed" || state === "rejected";
}

/**
 * One branch offered for landing.
 *
 * `testedOn` and `testedTree` are the evidence: the commit of `main` the
 * checks ran against, and the tree the checks actually saw. Landing requires
 * the tree produced at landing time to be that same tree.
 */
export interface Candidate {
  id: string;
  job: string;
  branch: string;
  base: string;
  head: string;
  state: CandidateState;
  testedOn: string | null;
  testedTree: string | null;
  landedCommit: string | null;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Check {
  name: string;
  passed: boolean;
  detail: string;
}

/** What the gate should do with one candidate, given where `main` is now. */
export type Step = "test" | "land" | "wait";

/**
 * The rule that makes a stale green harmless.
 *
 * A passed candidate is only landable while `main` still points at the commit
 * it was tested on. If `main` moved, the tree that was green no longer exists
 * and the candidate goes back to the suite.
 */
export function nextStep(candidate: Candidate, main: string): Step {
  switch (candidate.state) {
    case "queued":
    case "testing":
      return "test";
    case "passed":
      return candidate.testedOn === main ? "land" : "test";
    case "landed":
    case "rejected":
      return "wait";
  }
}
