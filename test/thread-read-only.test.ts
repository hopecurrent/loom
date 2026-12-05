// SPDX-License-Identifier: LicenseRef-Proprietary
// 0106: a thread store opens for reading without changing it
// (`JOB-thread-read-only`). `openReadOnly` creates nothing where no store
// exists, refuses a store whose `threads` table lacks a column, and writes no
// byte to the file it opens.
//
// Every case works in a new temporary folder and removes the folder at the end.
// SQLite may add `-wal` and `-shm` files beside the store; the cases ignore
// those two.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { ThreadInput } from "../src/core/index.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";

const ISSUE = "0001-a";

const INPUT: ThreadInput = {
  target: "app",
  issue: ISSUE,
  inputCommit: "a".repeat(40),
  model: "m",
  budgetMicroUsd: 1_000_000,
  budgetAttempts: 2,
  state: "waiting",
  createdAt: 1000,
};

/** A fresh folder, and the call that removes it. */
function withDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-thread-read-only-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A store on `path` holding two threads, closed again. */
function twoThreads(path: string): void {
  const store = ThreadStore.open(path);
  try {
    const first = store.create(INPUT);
    assert.equal(first.ok, true);
    const second = store.create({ ...INPUT, issue: "0001-b" });
    assert.equal(second.ok, true);
  } finally {
    store.close();
  }
}

test("a store opened read-only returns the threads and changes no byte", () => {
  withDir((dir) => {
    const path = join(dir, "threads.db");
    twoThreads(path);
    const before = readFileSync(path);

    const store = ThreadStore.openReadOnly(path);
    try {
      assert.equal(store.all().length, 2);
    } finally {
      store.close();
    }

    assert.deepEqual(readFileSync(path), before);
  });
});

test("a path with no store is refused, and nothing is created", () => {
  withDir((dir) => {
    assert.throws(
      () => ThreadStore.openReadOnly(join(dir, "var", "weaver.db")),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.startsWith("no thread store at "), error.message);
        return true;
      },
    );
    assert.deepEqual(readdirSync(dir), []);
  });
});

test("a store whose threads table lacks a column is refused by name", () => {
  withDir((dir) => {
    const path = join(dir, "threads.db");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE threads (target TEXT, issue TEXT)");
    db.close();
    assert.equal(existsSync(path), true);

    assert.throws(
      () => ThreadStore.openReadOnly(path),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.endsWith("has no column input_commit"), error.message);
        return true;
      },
    );
  });
});

test("a write through a read-only store throws and changes no byte", () => {
  withDir((dir) => {
    const path = join(dir, "threads.db");
    twoThreads(path);
    const before = readFileSync(path);

    const store = ThreadStore.openReadOnly(path);
    try {
      assert.throws(() => store.park("app", ISSUE, 1, "x"));
    } finally {
      store.close();
    }

    assert.deepEqual(readFileSync(path), before);
  });
});
