// SPDX-License-Identifier: LicenseRef-Proprietary
// 0109: a migration plan as lines the owner can read (`JOB-migrate-lines`).
// The cases open no store and make no folder.
import assert from "node:assert/strict";
import test from "node:test";
import { migrationLines } from "../src/migrate.ts";
import type { MigrationStep } from "../src/core/index.ts";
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

function step(
  issue: string,
  state: ThreadState,
  action: MigrationStep["action"],
): MigrationStep {
  return { thread: { ...BASE, issue, state }, action };
}

function four(): MigrationStep[] {
  return [
    step("0001-a", "landed", "copy"),
    step("0002-b", "waiting", "move"),
    step("0003-c", "running", "leave"),
    step("0004-d", "parked", "already-here"),
  ];
}

test("one line per step, in order, then the count of each action", () => {
  assert.deepEqual(migrationLines(four(), false), [
    "migrate app: 0001-a, landed, copied",
    "migrate app: 0002-b, waiting, moved",
    "migrate app: 0003-c, running, left",
    "migrate app: 0004-d, parked, already here",
    "migrate: 1 copied, 1 moved, 1 left, 1 already here",
  ]);
});

test("a dry run says what it would do, and leaves leave", () => {
  assert.deepEqual(migrationLines(four(), true), [
    "migrate app: 0001-a, landed, would copy",
    "migrate app: 0002-b, waiting, would move",
    "migrate app: 0003-c, running, left",
    "migrate app: 0004-d, parked, already here",
    "migrate: 1 would copy, 1 would move, 1 left, 1 already here",
  ]);
});

test("no steps is the count line alone", () => {
  assert.deepEqual(migrationLines([], false), [
    "migrate: 0 copied, 0 moved, 0 left, 0 already here",
  ]);
});
