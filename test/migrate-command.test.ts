// SPDX-License-Identifier: LicenseRef-Proprietary
// 0111: `loom migrate` moves issues from another install (`JOB-migrate`).
// The command holds no rule of its own: it reads the old store, plans, prints
// the plan, and writes it, unless `--dry-run` says to write nothing.
//
// Every case makes an old folder and a new folder in a new temporary folder,
// fills `old/var/weaver.db`, closes it, runs the command with the new folder as
// its working folder, and removes the temporary folder at the end.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Thread } from "../src/core/thread.ts";
import { MIGRATE_USAGE, migrateCommand } from "../src/migrate.ts";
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

/** An old install, and a new one beside it, in one temporary folder. */
function twoInstalls() {
  const root = mkdtempSync(join(tmpdir(), "loom-migrate-command-"));
  const oldDir = join(root, "old");
  const newDir = join(root, "new");
  const oldDb = join(oldDir, "var", "weaver.db");
  const newDb = join(newDir, "var", "weaver.db");
  const lines = { out: [] as string[], err: [] as string[] };
  const run = (argv: readonly string[]) =>
    migrateCommand(argv, {
      cwd: newDir,
      now: () => NOW,
      out: (line) => lines.out.push(line),
      err: (line) => lines.err.push(line),
    });
  const fillOld = (threads: readonly Thread[]) => {
    const store = ThreadDb.open(oldDb);
    try {
      for (const thread of threads) store.copyIn(thread, 3000, "from a previous install");
    } finally {
      store.close();
    }
  };
  const read = (path: string) => {
    const store = ThreadDb.open(path);
    try {
      return store.all();
    } finally {
      store.close();
    }
  };
  const done = () => rmSync(root, { recursive: true, force: true });
  return { root, oldDir, newDir, oldDb, newDb, lines, run, fillOld, read, done };
}

const LANDED: Thread = {
  ...BASE,
  state: "landed",
  landedCommit: "b".repeat(40),
};
const WAITING: Thread = { ...BASE, issue: "0002-b", createdAt: 1100, updatedAt: 2100 };
const RUNNING: Thread = {
  ...BASE,
  issue: "0003-c",
  state: "running",
  createdAt: 1200,
  updatedAt: 2200,
};

test("a migration copies a landed thread, moves a waiting one, and leaves a running one", async () => {
  const i = twoInstalls();
  try {
    i.fillOld([LANDED, WAITING, RUNNING]);
    assert.equal(await i.run(["--from=../old"]), 0);

    const here = i.read(i.newDb);
    assert.deepEqual(
      here.map((thread) => thread.issue),
      ["0001-a", "0002-b"],
    );

    const [oldLanded, oldWaiting, oldRunning] = i.read(i.oldDb);
    assert.equal(oldLanded?.issue, "0001-a");
    assert.equal(oldWaiting?.issue, "0002-b");
    assert.equal(oldWaiting?.state, "parked");
    assert.deepEqual(oldRunning, RUNNING);
    assert.equal(i.lines.out.at(-1), "migrate: 1 copied, 1 moved, 1 left, 0 already here");
  } finally {
    i.done();
  }
});

test("a dry run prints the plan and writes neither store", async () => {
  const i = twoInstalls();
  try {
    i.fillOld([LANDED, WAITING, RUNNING]);
    const before = readFileSync(i.oldDb);
    assert.equal(await i.run(["--from=../old", "--dry-run"]), 0);

    assert.equal(i.lines.out.at(-1), "migrate: 1 would copy, 1 would move, 1 left, 0 already here");
    assert.deepEqual(readFileSync(i.oldDb), before);
    assert.deepEqual(i.read(i.newDb), []);
  } finally {
    i.done();
  }
});

test("--repo plans only that target's threads", async () => {
  const i = twoInstalls();
  try {
    i.fillOld([BASE, { ...BASE, target: "web" }]);
    assert.equal(await i.run(["--from=../old", "--repo=web"]), 0);

    const oldApp = i.read(i.oldDb).find((thread) => thread.target === "app");
    assert.equal(oldApp?.state, "waiting");
    const here = i.read(i.newDb);
    assert.equal(here.length, 1);
    assert.equal(here[0]?.target, "web");
  } finally {
    i.done();
  }
});

test("an old install with no thread store exits 1 and creates nothing", async () => {
  const i = twoInstalls();
  try {
    assert.equal(await i.run(["--from=../old"]), 1);
    assert.ok(i.lines.err.some((line) => line.startsWith("loom migrate: no thread store at ")));
    assert.equal(existsSync(i.oldDir), false);
  } finally {
    i.done();
  }
});

test("a missing --from and an unknown flag are usage errors", async () => {
  const i = twoInstalls();
  try {
    assert.equal(await i.run([]), 2);
    assert.equal(await i.run(["--from=../old", "--force"]), 2);
    assert.deepEqual(i.lines.err, [MIGRATE_USAGE, MIGRATE_USAGE]);
  } finally {
    i.done();
  }
});
