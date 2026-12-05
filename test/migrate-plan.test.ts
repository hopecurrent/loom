// SPDX-License-Identifier: LicenseRef-Proprietary
// 0108: the steps that migrate the threads of one install into another
// (`JOB-migrate-plan`). The cases open no store and make no folder.
import assert from "node:assert/strict";
import test from "node:test";
import { planMigration } from "../src/core/index.ts";
import type { Thread, ThreadState } from "../src/core/thread.ts";

const BASE: Thread = {
  target: "app",
  issue: "0001-a",
  inputCommit: "a".repeat(40),
  model: "m",
  budgetMicroUsd: 1_000_000,
  budgetAttempts: 2,
  state: "waiting",
  attempts: [],
  spentMicroUsd: 0,
  candidate: null,
  landedCommit: null,
  reason: null,
  createdAt: 1000,
  updatedAt: 2000,
};

const ISSUES = ["0001-a", "0002-b", "0003-c", "0004-d", "0005-e", "0006-f"];
const STATES: readonly ThreadState[] = [
  "waiting",
  "ready",
  "running",
  "candidate",
  "landed",
  "parked",
];

function six(): Thread[] {
  return ISSUES.map((issue, i) => ({ ...BASE, issue, state: STATES[i] }));
}

test("an empty new install takes the action each status names", () => {
  const steps = planMigration(six(), []);
  assert.deepEqual(
    steps.map((step) => step.action),
    ["move", "move", "leave", "leave", "copy", "move"],
  );
});

test("a thread the new install already holds is already-here", () => {
  const from = six();
  const steps = planMigration(from, from);
  assert.equal(steps.length, 6);
  for (const step of steps) assert.equal(step.action, "already-here");
});

test("a repo plans only that target's threads", () => {
  const from: Thread[] = [BASE, { ...BASE, target: "web" }];
  const steps = planMigration(from, [BASE], "web");
  assert.equal(steps.length, 1);
  assert.equal(steps[0].thread.target, "web");
  assert.equal(steps[0].action, "move");
});

test("the steps keep from's threads and order, and the call is repeatable", () => {
  const from = six();
  const first = planMigration(from, []);
  assert.deepEqual(
    first.map((step) => step.thread),
    from,
  );
  assert.deepEqual(planMigration(from, []), first);
});
