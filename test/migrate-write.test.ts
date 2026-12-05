// SPDX-License-Identifier: LicenseRef-Proprietary
// 0110: a migration plan written to the two stores (`JOB-migrate-write`).
// `applyMigration` copies a thread into the new install, moves it by parking
// the old one, and writes nothing for a thread that stays or is already here.
//
// Every case makes an old folder and a new folder in a new temporary folder,
// opens `var/weaver.db` in each, and removes the temporary folder at the end.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ApproveError, resume } from "../src/approve.ts";
import { applyMigration } from "../src/migrate.ts";
import type { MigrationStores } from "../src/migrate.ts";
import type { MigrationStep } from "../src/core/index.ts";
import type { Thread } from "../src/core/thread.ts";
import { ThreadDb } from "../src/thread.ts";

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

const NOW = 9000;

/** An old and a new install, each with its own store, in one temporary folder. */
function twoStores(thread: Thread) {
  const root = mkdtempSync(join(tmpdir(), "loom-migrate-write-"));
  const oldDir = join(root, "old");
  const newDir = join(root, "new");
  const from = ThreadDb.open(join(oldDir, "var", "weaver.db"));
  const here = ThreadDb.open(join(newDir, "var", "weaver.db"));
  from.copyIn(thread, 3000, "from nowhere");
  const stores: MigrationStores = { from, here, fromDir: oldDir, hereDir: newDir, now: NOW };
  const done = () => {
    from.close();
    here.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { from, here, oldDir, newDir, stores, done };
}

function step(thread: Thread, action: MigrationStep["action"]): MigrationStep {
  return { thread, action };
}

test("a move copies the thread into the new store and parks the old one", () => {
  const { from, here, newDir, stores, done } = twoStores(BASE);
  try {
    applyMigration([step(BASE, "move")], stores);
    assert.deepEqual(here.all(), [BASE]);
    const old = from.get(BASE.target, BASE.issue);
    assert.equal(old?.state, "parked");
    assert.equal(old?.reason, "moved to " + newDir);
  } finally {
    done();
  }
});

test("a copy leaves the thread in the new store and the old one as it was", () => {
  const landed: Thread = { ...BASE, state: "landed", landedCommit: "b".repeat(40) };
  const { from, here, stores, done } = twoStores(landed);
  try {
    applyMigration([step(landed, "copy")], stores);
    assert.deepEqual(here.all(), [landed]);
    assert.deepEqual(from.all(), [landed]);
  } finally {
    done();
  }
});

test("a leave and an already-here write nothing", () => {
  const running: Thread = { ...BASE, state: "running" };
  const { from, here, stores, done } = twoStores(running);
  try {
    applyMigration([step(running, "leave"), step(running, "already-here")], stores);
    assert.deepEqual(here.all(), []);
    assert.deepEqual(from.all(), [running]);
  } finally {
    done();
  }
});

test("a move of a parked thread keeps its own reason", () => {
  const parked: Thread = {
    ...BASE,
    state: "parked",
    reason: "0001-a is no longer approved: the owner said so",
  };
  const { from, here, stores, done } = twoStores(parked);
  try {
    applyMigration([step(parked, "move")], stores);
    assert.equal(here.get(parked.target, parked.issue)?.reason, parked.reason);
    assert.equal(from.get(parked.target, parked.issue)?.reason, parked.reason);
    assert.throws(
      () => resume({ target: parked.target, issue: parked.issue, now: NOW, threads: here }),
      (error: unknown) => error instanceof ApproveError,
    );
  } finally {
    done();
  }
});

test("a second call with the same steps writes nothing new", () => {
  const { here, from, stores, done } = twoStores(BASE);
  try {
    applyMigration([step(BASE, "move")], stores);
    const hereBefore = here.all();
    const fromBefore = from.all();
    applyMigration([step(BASE, "move")], stores);
    assert.deepEqual(here.all(), hereBefore);
    assert.deepEqual(from.all(), fromBefore);
  } finally {
    done();
  }
});
