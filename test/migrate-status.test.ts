// SPDX-License-Identifier: LicenseRef-Proprietary
// 0107: the migration action for a thread in each status
// (`JOB-migrate-status`). The cases open no store and make no folder.
import assert from "node:assert/strict";
import test from "node:test";
import { actionForState, type MigrationAction } from "../src/core/index.ts";
import { THREAD_STATES } from "../src/core/thread.ts";

test("each status names its migration action", () => {
  assert.equal(actionForState("landed"), "copy");
  assert.equal(actionForState("waiting"), "move");
  assert.equal(actionForState("ready"), "move");
  assert.equal(actionForState("parked"), "move");
  assert.equal(actionForState("running"), "leave");
  assert.equal(actionForState("candidate"), "leave");
});

test("every member of THREAD_STATES gives copy, move, or leave", () => {
  const named: readonly MigrationAction[] = ["copy", "move", "leave"];
  for (const state of THREAD_STATES) {
    assert.ok(named.includes(actionForState(state)), state);
  }
});
