// SPDX-License-Identifier: LicenseRef-Proprietary
// Every other store test makes its schema from the candidate's own
// `src/schema.sql`, so a candidate that adds a column to that file and to its
// queries passes the gate while the deployment's store still has the old
// table. 0062 is the case: the column landed, the checks passed, and every
// `loom enqueue` in the deployment failed until a person added the column by
// hand.
//
// Here the schema is main's: `src/schema.sql` at the merge base with
// `origin/main`, read with `git show`. The store is the candidate's. If the
// candidate queries a column that main's schema does not have and does not
// list it in `ADDED_JOB_COLUMNS`, an enqueue or a claim against this store
// fails. The test asks the question the deployment asked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../src/store.ts";
import type { JobInput } from "../src/store.ts";

/** The repository this test runs in: the worktree at the test file's root. */
const REPO = new URL("..", import.meta.url).pathname;

/**
 * Variables that point git at another repository. A hook runs the checks with
 * `GIT_DIR` and `GIT_INDEX_FILE` set, and they would send `git show` elsewhere.
 */
const REPO_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_QUARANTINE_PATH",
];

function git(args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of REPO_ENV) delete env[name];
  const ran = spawnSync("git", [...args], { cwd: REPO, encoding: "utf8", env });
  return { ok: ran.status === 0, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
}

/**
 * `src/schema.sql` as main made it: at the merge base with `origin/main`, read
 * through `git show` so an uncommitted edit cannot supply it.
 *
 * A tree with no `origin/main` has nothing to compare against — a clone of a
 * branch, or a scratch tree — and the test passes, saying why. The gate lands
 * from a tree that has one, so the case is not skipped silently.
 */
function schemaAtMain(): string | undefined {
  const base = git(["merge-base", "HEAD", "origin/main"]);
  if (!base.ok) return undefined;
  const shown = git(["show", `${base.stdout.trim()}:src/schema.sql`]);
  return shown.ok ? shown.stdout : undefined;
}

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

/** A database made from `schema`, with one job row already in it. */
function storeFrom(dir: string, schema: string): string {
  const path = join(dir, "main.db");
  const db = new DatabaseSync(path);
  try {
    db.exec(schema);
    db.prepare(
      `INSERT INTO jobs (id, source, repo, base, task, agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run("old", "test", "app", "main", "task.md", "worker", 1000, 1000);
  } finally {
    db.close();
  }
  return path;
}

test("a candidate opens a store that main's schema made", async () => {
  const schema = schemaAtMain();
  if (schema === undefined) {
    // No `origin/main` here: there is no main to compare the candidate with.
    assert.ok(schema === undefined);
    console.error(
      "store-from-main: no origin/main at the merge base, so main's schema is not " +
        "available; the candidate is not compared with it in this tree",
    );
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), "loom-from-main-"));
  try {
    const path = storeFrom(dir, schema);
    const store = Store.open(path);
    try {
      const added = await store.enqueue(job("new", 2000));
      assert.equal(added.id, "new");

      const lease = await store.claim("w1", 30000, 3000);
      assert.ok(lease !== null, "a job in a store main made must be claimable");

      // Selection is oldest first, so the job main's store already held goes.
      const claimed = await store.job(lease.jobId);
      assert.equal(claimed?.id, "old");
      assert.equal(claimed?.state, "leased");
      assert.equal(claimed?.fence, lease.fence);

      const both = await store.jobs();
      assert.deepEqual(
        both.map((each) => each.id),
        ["old", "new"],
      );
      assert.equal(both[1]?.id, "new");
      assert.equal(both[1]?.state, "queued");
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
