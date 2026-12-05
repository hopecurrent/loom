// SPDX-License-Identifier: LicenseRef-Proprietary
// 0079: the tick applies `park` and `notify`. A thread past its attempts ends
// parked after one tick, the thread's transition commits with the park, and
// `NOTIFY_CMD` runs once with the issue's name. A tick with nothing to do
// changes no store's bytes. Every case builds a real repository with a real
// `main`, because the approved issues and their commit are read from git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { applyAction, DEFAULT_THREADS_DB, tickCommand } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Action, Thread } from "../src/core/index.ts";
import type { tick } from "../src/tick.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  LOOM_MODEL: ALLOWED,
  LOOM_MODELS_ALLOWED: ALLOWED,
  LOOM_DAY_CAP_USD: "25.00",
};
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete ENV[name];

/** The one issue every case works. */
const A = "0002-a-brief";

function git(cwd: string, args: readonly string[]): string {
  const ran = spawnSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", env: ENV },
  );
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

/** One brief, approved, waiting on the ids it names. */
function brief(id: string, blockedBy: readonly string[] = []): string {
  return [
    "---",
    `id: ${id}`,
    `blocked-by: [${blockedBy.join(", ")}]`,
    "approved: 2026-12-03",
    "---",
    `# ${id}`,
    "",
    "## Definition of done",
    "",
    "it works",
    "",
  ].join("\n");
}

interface Fixture {
  /** The clone the tick reads: `--repo=app` resolves to it. */
  repo: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** The commit `main` holds. */
  main: string;
  /** A record of every `NOTIFY_CMD` call: one line per call, its arguments. */
  notified: () => string[];
  /** The environment a pass runs with, with `NOTIFY_CMD` recording its calls. */
  env: NodeJS.ProcessEnv;
  run: (extra?: Parameters<typeof tick>[1]) => Promise<{ lines: string[]; code: number }>;
}

/**
 * A temporary repository with `A` approved, and a home directory for the
 * stores. The clone has an origin, so the tick's fetch has a remote to fetch
 * from. `NOTIFY_CMD` is a script that appends its argument to a file, so a case
 * reads how many times it ran and what it was told.
 */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-park-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      // `A` waits on an issue no thread names, so its thread has a blocker
      // that has not landed and no window queues an attempt (`JOB-waiting-starts`).
      writeFileSync(join(seed, "plan", "issues", `${A}.md`), brief(A, ["0001-not-handed-in"]));
      writeFileSync(join(seed, "README.md"), "app\n");
      git(seed, ["add", "-A"]);
      git(seed, ["commit", "--quiet", "-m", "chore: seed"]);
      git(seed, ["push", "--quiet", "origin", "main"]);

      const home = join(dir, "home");
      mkdirSync(home, { recursive: true });
      const clone = join(home, "var", "repos", "app");
      mkdirSync(dirname(clone), { recursive: true });
      git(dir, ["clone", "--quiet", origin, clone]);

      const calls = join(dir, "notified.txt");
      const notifier = join(dir, "notify.sh");
      writeFileSync(notifier, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${calls}'\n`, { mode: 0o755 });
      const env: NodeJS.ProcessEnv = { ...ENV, NOTIFY_CMD: `sh '${notifier}'` };

      const lines: string[] = [];
      const run: Fixture["run"] = async (extra = {}) => {
        lines.length = 0;
        const code = await tickCommand(["--repo=app"], {
          cwd: home,
          env,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: () => undefined,
          ...extra,
        });
        return { lines: [...lines], code };
      };

      const notified = (): string[] => {
        try {
          return readFileSync(calls, "utf8").split("\n").filter((line) => line !== "");
        } catch {
          return [];
        }
      };

      await fn({ repo: clone, home, main: git(clone, ["rev-parse", "main"]), notified, env, run });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The kinds of the lines one pass printed, in order. */
function kinds(lines: readonly string[]): string[] {
  return lines.map((line) => line.split(" ")[0]?.replace(/:$/, "") ?? "");
}

function threadOf(home: string): Thread | undefined {
  const threads = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
  try {
    return threads.get("app", A);
  } finally {
    threads.close();
  }
}

/**
 * A thread that has used its one attempt: opened with a budget of one, started
 * on `A-1`, and refused the run's result with `configuration`, which is a
 * reason no retry settles. Both moves are the core's own transitions, so the
 * state is one the loop reaches and not one a shortcut wrote.
 */
function spentAttempt(f: Fixture): void {
  const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
  try {
    const opened = threads.create({
      target: "app",
      issue: A,
      inputCommit: f.main,
      model: ALLOWED,
      budgetMicroUsd: 5_000_000,
      budgetAttempts: 1,
      createdAt: NOW,
    });
    assert.equal(opened.ok, true, opened.ok ? "" : opened.message);
    const ready = threads.makeReady("app", A, NOW);
    assert.equal(ready.ok, true, ready.ok ? "" : ready.message);
    const started = threads.start("app", A, NOW, `${A}-1`, ALLOWED);
    assert.equal(started.ok, true, started.ok ? "" : started.message);
    const failed = threads.fail("app", A, NOW + 1, "configuration");
    assert.equal(failed.ok, true, failed.ok ? "" : failed.message);
  } finally {
    threads.close();
  }
}

/**
 * Everything the two stores a pass writes hold, as one string: the rows of each
 * SQLite file read through the database itself, and whether its write-ahead
 * companions are there.
 *
 * The rows are read rather than the bytes because opening a store is not free
 * of them: SQLite touches a header page when a connection opens and closes,
 * which is not a write a pass made. A row that moved, appeared or went is.
 */
function stateOf(home: string): string {
  // The thread record and the job store are the two a pass writes its actions
  // to; the ledger and the lander's record are read by a pass and written by
  // none of its actions.
  const files = ["var/weaver.db", "var/loom.db"];
  const parts: string[] = [];
  for (const file of files) {
    for (const beside of ["", "-wal", "-shm"]) {
      parts.push(`${file}${beside}=${existsSync(join(home, file + beside)) ? "there" : "<absent>"}`);
    }
    const path = join(home, file);
    assert.ok(existsSync(path), `${file} is there before the quiet pass`);
    try {
      const db = new DatabaseSync(path);
      try {
        const rows = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((table) => {
            const name = String(table.name);
            return `${name}:${JSON.stringify(db.prepare(`SELECT * FROM ${name} ORDER BY 1`).all())}`;
          });
        parts.push(`${file}.rows=${rows.join("|")}`);
      } finally {
        db.close();
      }
    } catch {
      parts.push(`${file}.rows=<absent>`);
    }
  }
  return parts.join("\n");
}

test(
  "a thread past its attempts ends parked after one tick, and the owner hears once",
  withRepo(async (f) => {
    spentAttempt(f);

    const pass = await f.run({ main: f.main });
    assert.equal(pass.code, 0);
    assert.deepEqual(kinds(pass.lines), ["park"], "the budget is the only thing decide says");
    assert.deepEqual(f.notified(), [], "a park alone does not notify");

    const thread = threadOf(f.home);
    assert.equal(thread?.state, "parked", "the tick applied the park");
    assert.match(thread?.reason ?? "", /used 1 of 1 attempts/, "with the park's reason");

    // The park is a transition, so it left its one event row: the write and the
    // event committed together.
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      const events = threads.events("app", A);
      assert.equal(events.at(-1)?.transition, "park");
      assert.equal(events.at(-1)?.toState, "parked");
    } finally {
      threads.close();
    }

    // The next pass reads a parked thread and starts nothing more.
    const again = await f.run({ main: f.main });
    assert.deepEqual(again.lines, [], "a parked thread gives no action");
    assert.equal(threadOf(f.home)?.state, "parked");
  }),
);

test(
  "a notify runs NOTIFY_CMD once, with the issue's name",
  withRepo(async (f) => {
    spentAttempt(f);
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      const parked = threads.park("app", A, NOW + 2, `${A} used 1 of 1 attempts`);
      assert.equal(parked.ok, true, parked.ok ? "" : parked.message);
    } finally {
      threads.close();
    }

    const action: Action = {
      kind: "notify",
      target: "app",
      issue: A,
      subject: A,
      reason: `${A} spent its budget and waits on a person`,
    };
    const pass = await f.run({ main: f.main, decide: () => [action] });
    assert.equal(pass.code, 0);
    assert.deepEqual(kinds(pass.lines), ["notify"]);

    const calls = f.notified();
    assert.equal(calls.length, 1, "the command ran once");
    assert.match(calls[0] ?? "", new RegExp(A), "and it was told the issue's name");
    assert.match(calls[0] ?? "", /waits on a person/);
    assert.equal(threadOf(f.home)?.state, "parked", "a notify writes no row");
  }),
);

test(
  "a tick with no action changes no store's bytes",
  withRepo(async (f) => {
    // The thread is opened, as `loom approve` opens it, and left `waiting` on
    // a blocker that has no thread, so a pass has nothing to do: the store a
    // pass reads is settled before the pass it is read against
    // (`JOB-waiting-starts`).
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      const opened = threads.create({
        target: "app",
        issue: A,
        inputCommit: f.main,
        model: ALLOWED,
        budgetMicroUsd: 5_000_000,
        budgetAttempts: 2,
        createdAt: NOW,
      });
      assert.equal(opened.ok, true, opened.ok ? "" : opened.message);
    } finally {
      threads.close();
    }
    const ran = await f.run({ main: f.main });
    assert.equal(ran.code, 0);
    assert.deepEqual(ran.lines, [], "a pass with nothing to do prints nothing");
    const before = stateOf(f.home);

    let asked = 0;
    const quiet = await f.run({
      main: f.main,
      decide: () => {
        asked += 1;
        return [];
      },
    });
    assert.equal(quiet.code, 0);
    assert.equal(asked, 1, "the pass asked decide, and applied nothing it gave");
    assert.deepEqual(quiet.lines, []);
    assert.equal(stateOf(f.home), before, "no store holds a different row");
    assert.deepEqual(f.notified(), [], "and nothing was announced");
  }),
);

test(
  "an applied park writes the thread's move once, and a refused one writes nothing",
  withRepo(async (f) => {
    spentAttempt(f);
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    const { Store } = await import("../src/store.ts");
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    try {
      const reason = `${A} used 1 of 1 attempts`;
      const apply = (now: number): Promise<void> =>
        applyAction(
          { kind: "park", target: "app", issue: A, reason },
          { repo: f.repo, base: "main", now, env: f.env, cwd: f.home, threads, jobs },
        );

      const before = threads.events("app", A).length;
      await apply(NOW + 2);
      const events = threads.events("app", A);
      assert.equal(events.length, before + 1, "the park is one transaction, so one event row");
      assert.equal(events.at(-1)?.transition, "park");
      assert.equal(events.at(-1)?.toState, "parked");
      assert.equal(events.at(-1)?.fromState, "ready", "the state the transition moved from");
      assert.equal(threads.get("app", A)?.state, "parked");
      assert.equal(threads.get("app", A)?.reason, reason, "with the reason a person reads");

      // A second, stale park: the store refuses it, and the refusal is not an
      // error. No event row is written, because no thread moved.
      await apply(NOW + 3);
      assert.equal(threads.events("app", A).length, before + 1, "a refused park writes nothing");
      assert.equal(threads.get("app", A)?.reason, reason, "and the thread keeps the first park");
    } finally {
      jobs.close();
      threads.close();
    }
  }),
);
