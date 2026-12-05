// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import test from "node:test";
import { decide } from "../src/core/index.ts";
import type { Job, Thread, View } from "../src/core/index.ts";

/**
 * `JOB-finished-run-settles`: a job that finishes between the two reads of one
 * pass is `succeeded` in the view while its thread still names no candidate.
 * The candidate that job names is recorded by the next pass, so this pass
 * gives no action; only a job that names no candidate parks the thread.
 */

const COMMIT = "a".repeat(40);
const HEAD = "b".repeat(40);

const THREAD: Thread = {
  target: "app", issue: "i1", inputCommit: COMMIT, model: "m",
  budgetMicroUsd: 5_000_000, budgetAttempts: 2, state: "running", attempts: ["i1-1"],
  spentMicroUsd: 0, candidate: null, landedCommit: null, reason: null,
  createdAt: 1000, updatedAt: 2000,
};

const JOB: Job = {
  id: "i1-1", source: "test", repo: "app", base: "main", task: "plan/issues/i1.md",
  inputCommit: COMMIT, model: "m", candidate: null, agent: "worker", priority: 0,
  attempts: 1, maxAttempts: 2, fence: 1, state: "succeeded", createdAt: 1000, updatedAt: 2000,
};

function view(job: Job): View {
  return {
    approved: [{ id: "i1", target: "app", task: "plan/issues/i1.md", blockedBy: [], priority: 0, commit: COMMIT, model: "m" }],
    threads: [THREAD], jobs: [job], leases: [], main: HEAD,
    spentTodayMicroUsd: 0, dayCapMicroUsd: 50_000_000, models: ["m"],
  };
}

test("a finished run that names a candidate gives no action", () => {
  assert.deepEqual(
    decide(view({ ...JOB, candidate: { branch: "job/i1-1", head: HEAD } }), 9000),
    [],
  );
});

test("a finished run that names no candidate parks the thread", () => {
  assert.deepEqual(decide(view(JOB), 9000), [{
    kind: "park", target: "app", issue: "i1",
    reason: "i1 succeeded with no candidate; there is nothing for the gate to test",
  }]);
});
