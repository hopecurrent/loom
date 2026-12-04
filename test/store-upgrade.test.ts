// SPDX-License-Identifier: LicenseRef-Proprietary
// A store made before 0062 has a `jobs` table with no `input_commit`, one made
// before 0063 has none named `model`, and one made before 0064 has neither
// `candidate_branch` nor `candidate_head`; `CREATE TABLE IF NOT EXISTS` leaves
// it that way. Opening it must add the columns, so an enqueue works and the
// rows already there still read. Opening it a second time changes nothing.
//
// `ADDED_JOB_COLUMNS` in `src/store.ts` is the list; a later issue that adds a
// column to `jobs` adds it here.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../src/store.ts";
import type { JobInput } from "../src/store.ts";

/**
 * The `jobs` table as it stood before 0062: every column but `input_commit`.
 * 0063's `model` and 0064's `candidate_branch` and `candidate_head` are added
 * at open too, so one old table proves all four.
 */
const OLD_JOBS = `
CREATE TABLE jobs (
  id           TEXT    PRIMARY KEY,
  source       TEXT    NOT NULL,
  repo         TEXT    NOT NULL,
  base         TEXT    NOT NULL,
  task         TEXT    NOT NULL,
  agent        TEXT    NOT NULL,
  priority     INTEGER NOT NULL DEFAULT 0,
  attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts >= 1),
  fence        INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
  state        TEXT    NOT NULL DEFAULT 'queued',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
)`;

function job(id: string, createdAt: number): JobInput {
  return {
    id,
    source: "test",
    repo: "app",
    base: "main",
    task: "task.md",
    agent: "worker",
    priority: 0,
    createdAt,
  };
}

/** The columns of `jobs`, in table order. */
function columns(path: string): string[] {
  const db = new DatabaseSync(path);
  try {
    return db
      .prepare("PRAGMA table_info(jobs)")
      .all()
      .map((row) => String((row as { name: unknown }).name));
  } finally {
    db.close();
  }
}

/** A database with the pre-0062 table and one job row already in it. */
function oldStore(dir: string): string {
  const path = join(dir, "old.db");
  const db = new DatabaseSync(path);
  try {
    db.exec(OLD_JOBS);
    db.prepare(
      `INSERT INTO jobs (id, source, repo, base, task, agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run("old", "test", "app", "main", "task.md", "worker", 1000, 1000);
  } finally {
    db.close();
  }
  return path;
}

test("an older store gains the columns, and enqueues", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-upgrade-"));
  try {
    const path = oldStore(dir);
    assert.ok(!columns(path).includes("input_commit"));
    assert.ok(!columns(path).includes("model"), "0063's column is absent too");
    assert.ok(!columns(path).includes("candidate_branch"), "0064's columns are absent too");
    assert.ok(!columns(path).includes("candidate_head"), "0064's columns are absent too");

    const store = Store.open(path);
    try {
      await store.enqueue(job("new", 2000));
      const old = await store.job("old");
      const added = await store.job("new");
      assert.equal(old?.id, "old");
      assert.equal(old?.inputCommit, null);
      assert.equal(old?.model, null, "an older row names no model");
      assert.equal(old?.candidate, null, "an older row names no candidate");
      assert.equal(added?.id, "new");
      assert.equal(added?.inputCommit, null);
      assert.equal(added?.model, null);
      assert.equal(added?.candidate, null);
    } finally {
      store.close();
    }

    assert.ok(columns(path).includes("input_commit"));
    assert.ok(columns(path).includes("model"));
    assert.ok(columns(path).includes("candidate_branch"));
    assert.ok(columns(path).includes("candidate_head"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening an older store twice changes no column", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-upgrade-"));
  try {
    const path = oldStore(dir);
    const first = Store.open(path);
    first.close();
    const once = columns(path);

    const second = Store.open(path);
    try {
      await second.enqueue(job("new", 2000));
      assert.equal((await second.job("old"))?.id, "old");
    } finally {
      second.close();
    }
    assert.deepEqual(columns(path), once);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
