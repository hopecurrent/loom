// SPDX-License-Identifier: LicenseRef-Proprietary
// 0105: the store writes a whole thread that already has a history
// (`JOB-thread-copy`). `copyIn` takes the thread another store returned, writes
// every field as given, and appends one `copy-in` event in the same
// transaction. A thread the store already holds is refused, and its row and log
// stand.
//
// Every case opens its own store on a file in a new temporary folder and
// removes the folder at the end.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Thread } from "../src/core/index.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";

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

const AT = 5000;
const DETAIL = "from /old";

const LANDED: Thread = {
  ...BASE,
  state: "landed",
  attempts: ["0001-a-1", "0001-a-2"],
  spentMicroUsd: 7700,
  landedCommit: "b".repeat(40),
};

/** A store on a fresh folder, and the call that removes the folder. */
function withStore(fn: (store: ThreadStore) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-thread-copy-"));
  const store = ThreadStore.open(join(dir, "threads.db"));
  try {
    fn(store);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("copyIn writes the whole thread as given", () => {
  withStore((store) => {
    const result = store.copyIn(LANDED, AT, DETAIL);
    assert.equal(result.ok, true);
    assert.deepEqual(store.get("app", "0001-a"), LANDED);
  });
});

test("copyIn appends one copy-in event, in the thread's own state", () => {
  withStore((store) => {
    store.copyIn(LANDED, AT, DETAIL);
    const events = store.events("app", "0001-a");
    assert.equal(events.length, 1);
    const [event] = events;
    assert.equal(event?.transition, "copy-in");
    assert.equal(event?.at, AT);
    assert.equal(event?.fromState, "landed");
    assert.equal(event?.toState, "landed");
    assert.equal(event?.detail, DETAIL);
  });
});

test("copyIn refuses a second thread for the same target and issue", () => {
  withStore((store) => {
    store.copyIn(LANDED, AT, DETAIL);
    const second = store.copyIn({ ...BASE, state: "parked" }, AT, DETAIL);
    assert.equal(second.ok, false);
    assert.equal(second.ok ? null : second.reason, "invalid");
    assert.deepEqual(store.get("app", "0001-a"), LANDED);
    assert.equal(store.events("app", "0001-a").length, 1);
  });
});
