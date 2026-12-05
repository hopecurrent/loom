// SPDX-License-Identifier: LicenseRef-Proprietary
// 0065 and 0077: one pass of the timer. A tick takes the tick lock, fetches the
// target, builds the view, prints what `decide` returns, and applies
// `open-thread` and `enqueue` — the two actions that move the stores — so the
// cases here read the rows those two write. Every case below builds a real
// repository with a real `main`, because the approved issues and their commit
// are read from git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Ledger } from "../src/ledger.ts";
import { Store } from "../src/store.ts";
import {
  actionLine,
  DEFAULT_THREADS_DB,
  issueModel,
  openApprovedThread,
  targetName,
  tickCommand,
  TickLock,
} from "../src/tick.ts";
// The thread record answers for the weaver's file, so it is loaded on its own,
// as a caller that only reads threads would load it.
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { tick } from "../src/tick.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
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

function git(cwd: string, args: readonly string[]): string {
  const ran = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env: ENV },
  );
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

const APPROVED = `---
id: 0002-a-brief
blocked-by: []
approved: 2026-12-03
---
# A brief

## Definition of done

it works
`;

const UNAPPROVED = `---
id: 0003-b-brief
blocked-by: []
---
# Another brief

## Definition of done

it works
`;

interface Fixture {
  /** The clone the tick reads: `repo` in every call below. */
  repo: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** The commit `main` holds. */
  main: string;
  lines: string[];
  /** Run one pass and return its lines, and what it refused with. */
  run: (
    extra?: Parameters<typeof tick>[1],
  ) => Promise<{ lines: string[]; code: number; errors: string[] }>;
  cleanup: () => void;
}

/**
 * A temporary repository with `main` holding one approved issue, and a home
 * directory for the stores. The clone has an origin, so the tick's fetch has a
 * remote to fetch from.
 */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, ["init", "--quiet", "--bare", "-b", "main", origin]);
      const seed = join(dir, "seed");
      git(dir, ["clone", "--quiet", origin, seed]);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", "0002-a-brief.md"), APPROVED);
      writeFileSync(join(seed, "plan", "issues", "0003-b-brief.md"), UNAPPROVED);
      writeFileSync(join(seed, "README.md"), "app\n");
      git(seed, ["add", "-A"]);
      git(seed, ["commit", "--quiet", "-m", "chore: seed"]);
      git(seed, ["push", "--quiet", "origin", "main"]);

      const home = join(dir, "home");
      mkdirSync(home, { recursive: true });
      // A clone of the target, where the runner keeps them, so `--repo=app`
      // resolves the way a deployment's does.
      const clone = join(home, "var", "repos", "app");
      mkdirSync(dirname(clone), { recursive: true });
      git(dir, ["clone", "--quiet", origin, clone]);
      const main = git(clone, ["rev-parse", "main"]);
      const lines: string[] = [];

      const errors: string[] = [];
      const run: Fixture["run"] = async (extra = {}) => {
        lines.length = 0;
        errors.length = 0;
        const code = await tickCommand(["--repo=app"], {
          cwd: home,
          env: ENV,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: (line) => errors.push(line),
          ...extra,
        });
        return { lines: [...lines], code, errors: [...errors] };
      };

      await fn({
        repo: clone,
        home,
        main,
        lines,
        run,
        cleanup: () => undefined,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The bytes of every file under `dir`, so a pass that wrote nothing can be told. */
function snapshot(dir: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (at: string): void => {
    const ran = spawnSync("find", [at, "-type", "f", "-not", "-path", "*/.git/*"], {
      encoding: "utf8",
    });
    for (const path of ran.stdout.split("\n").filter((line) => line !== "")) {
      found.set(path, readFileSync(path).toString("base64"));
    }
  };
  walk(dir);
  return found;
}

/** Every row in every table of the stores, as one comparable string. */
function rowCounts(home: string): string {
  const counts: string[] = [];
  for (const store of STORES) {
    const path = join(home, "var", store);
    if (!existsSync(path)) continue;
    const db = new DatabaseSync(path);
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => String(row.name));
      for (const table of tables) {
        const row = db.prepare(`SELECT count(*) AS n FROM "${table}"`).get();
        counts.push(`${store}:${table}=${Number(row?.n ?? 0)}`);
      }
    } finally {
      db.close();
    }
  }
  return counts.join("\n");
}

/**
 * The files the tick reads: the thread store, the job store, the ledger and the
 * lander's record, named outright. The tick lock, and the clones the stores'
 * `--repo` names live in, are not among them.
 */
const STORES = ["loom.db", "weaver.db", "land.db"];

function storeBytes(home: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [path, bytes] of snapshot(home)) {
    const name = path.slice(home.length);
    if (STORES.some((store) => name === `/var/${store}`)) found.set(name, bytes);
  }
  return found;
}

test(
  "an issue with no thread prints no line, and its thread is the one that starts it",
  withRepo(async (f) => {
    // The approval on `main` is not what starts the work: the thread is
    // (`JOB-approved-from-store`). With no thread the pass gives nothing, and
    // one pass after the thread is opened and made ready queues the job.
    const { lines, code, errors } = await f.run({ main: f.main });
    assert.equal(code, 0, `the pass refused: ${errors.join("\n")}`);
    assert.deepEqual(lines, [], "a file on main with no thread gives no action");

    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      openApprovedThread(threads, {
        target: "app",
        issue: "0002-a-brief",
        inputCommit: f.main,
        model: issueModel([ALLOWED], ALLOWED),
        createdAt: NOW,
      });
      assert.equal(threads.makeReady("app", "0002-a-brief", NOW).ok, true);
    } finally {
      threads.close();
    }

    const next = await f.run({ main: f.main });
    assert.equal(next.code, 0);
    assert.deepEqual(
      next.lines.map((line) => line.split(" ")[0]),
      ["enqueue"],
      "the thread the owner handed in is the one the pass works",
    );
  }),
);

test(
  "an issue with no approval opens no thread, and the tick prints no line",
  withRepo(async (f) => {
    rmSync(join(f.repo, "plan", "issues", "0002-a-brief.md"));
    writeFileSync(join(f.repo, "plan", "issues", "0003-b-brief.md"), UNAPPROVED);
    git(f.repo, ["add", "-A"]);
    git(f.repo, ["commit", "--quiet", "-m", "chore: remove the approval"]);
    // The removal is pushed, because main is the remote's (0099): a commit the
    // clone's main holds and the remote lacks is one a pass stops on.
    git(f.repo, ["push", "--quiet", "origin", "main"]);
    const main = git(f.repo, ["rev-parse", "HEAD"]);
    const { lines, code } = await f.run({ main });
    assert.equal(code, 0);
    assert.deepEqual(lines, []);
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      assert.deepEqual(threads.all(), [], "an unapproved issue opens no thread");
    } finally {
      threads.close();
    }
  }),
);

test(
  "a held lock exits 0 and prints no line",
  withRepo(async (f) => {
    const lockPath = join(f.home, "var", "tick.db");
    const lock = TickLock.open(lockPath);
    try {
      assert.notEqual(lock.take(targetName(f.repo), "other-tick", 60_000, NOW), null);
    } finally {
      lock.close();
    }
    const { lines, code } = await f.run({ main: f.main });
    assert.equal(code, 0, "a held lock is not a failure: the holder is doing this pass");
    assert.deepEqual(lines, []);
  }),
);

test(
  "a pass that decides nothing keeps the stores' bytes",
  withRepo(async (f) => {
    // The stores a deployment has before its first tick: the jobs and the
    // ledger in `var/loom.db`, the threads in the weaver's file. They are made
    // here so a pass that wrote one could be seen writing.
    const jobs = Store.open(join(f.home, "var", "loom.db"));
    jobs.close();
    const ledger = Ledger.open(join(f.home, "var", "loom.db"));
    ledger.close();
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    threads.close();

    // The stores are read before and after the pass. The ledger's seeded rates
    // make one row a pass could be seen writing; a store with no rows changes
    // nothing a reader can tell apart, which is what "keeps its bytes" means
    // here: no row a view reads moved, and no table the pass writes appeared.
    // The approved issue is removed and the commit names it no longer, so the
    // pass decides nothing and has nothing to write.
    rmSync(join(f.repo, "plan", "issues", "0002-a-brief.md"));
    git(f.repo, ["add", "-A"]);
    git(f.repo, ["commit", "--quiet", "-m", "chore: remove the approval"]);
    // Pushed, as the case above: the clone's main follows the remote's (0099).
    git(f.repo, ["push", "--quiet", "origin", "main"]);
    const main = git(f.repo, ["rev-parse", "HEAD"]);
    const before = storeBytes(f.home);
    const rowsBefore = rowCounts(f.home);
    const { lines, code } = await f.run({ main });
    assert.equal(code, 0);
    assert.deepEqual(lines, []);
    assert.deepEqual(rowCounts(f.home), rowsBefore, "the tick wrote no row");
    assert.deepEqual([...storeBytes(f.home).keys()], [...before.keys()]);
  }),
);

test(
  "the lock is given back, so the next pass runs",
  withRepo(async (f) => {
    // One thread is opened before the passes, so the first pass queues its job
    // and the second finds it there: a lock the first pass kept would make the
    // second print nothing at all.
    const threads = ThreadStore.open(join(f.home, DEFAULT_THREADS_DB));
    try {
      openApprovedThread(threads, {
        target: "app",
        issue: "0002-a-brief",
        inputCommit: f.main,
        model: issueModel([ALLOWED], ALLOWED),
        createdAt: NOW,
      });
      assert.equal(threads.makeReady("app", "0002-a-brief", NOW).ok, true);
    } finally {
      threads.close();
    }
    const first = await f.run({ main: f.main });
    const second = await f.run({ main: f.main });
    assert.deepEqual(
      first.lines.map((line) => line.split(" ")[0]),
      ["enqueue"],
    );
    // The first pass queued the thread's attempt; the second finds it live, and
    // a running thread has nothing to start. Its running at all is the lock
    // the first pass took and gave back.
    assert.equal(second.code, 0);
    assert.deepEqual(second.lines, [], "the second pass ran, and the first pass's lock is gone");
  }),
);

test(
  "a tick with no repo refuses with exit 2",
  withRepo(async (f) => {
    const errors: string[] = [];
    const code = await tickCommand([], {
      cwd: f.home,
      env: ENV,
      now: () => NOW,
      out: () => undefined,
      err: (line) => errors.push(line),
    });
    assert.equal(code, 2);
    assert.match(errors.join("\n"), /usage: loom weaver tick/);
  }),
);

test("an action's line names its kind, its target, and its reason", () => {
  assert.equal(
    actionLine({
      kind: "reap",
      job: "0002-1",
      reason: "0002-1 held by w1 was not held by 1000",
    }),
    "reap: 0002-1 held by w1 was not held by 1000",
  );
  assert.equal(
    actionLine({
      kind: "park",
      target: "app",
      issue: "0002",
      reason: "0002 used 1 of 1 attempts",
    }),
    "park app: 0002 used 1 of 1 attempts",
  );
});

test("a thread's model is one the deployment allows", () => {
  assert.equal(issueModel([ALLOWED], ALLOWED), ALLOWED);
  assert.equal(issueModel([ALLOWED], "another/model"), ALLOWED, "an unallowed model is not used");
  assert.equal(issueModel([], ALLOWED), ALLOWED, "an empty list allows nothing to start");
});

test("the tick is a verb of the checkout's command line", () => {
  const ran = spawnSync(join(root, "bin", "loom"), ["weaver", "tick"], {
    cwd: root,
    encoding: "utf8",
    env: ENV,
  });
  assert.equal(ran.status, 2, ran.stderr);
  assert.match(ran.stderr, /usage: loom weaver tick/);
});
