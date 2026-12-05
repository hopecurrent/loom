// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * Land: merge `main` into a branch, run the checks read from `main`, and push
 * only under a lock.
 *
 * Four rules hold here, and each is one place in this file:
 *
 *  - the checks are read from `main`'s commit, never from the branch (`land`);
 *  - approval is policy: a diff that adds, removes or changes an `approved:`
 *    line under `plan/issues/` is refused, so only a commit made outside the
 *    gate can approve;
 *  - the commit that is pushed is the commit the checks ran on, and a `main`
 *    that moved sends the candidate back through the merge and the checks;
 *  - one lander at a time: the lock is one row, taken in one transaction;
 *  - the only push is a plain `git push` of a descendant of `main`. There is
 *    no force flag in this file, and git refuses anything else.
 *
 * `land` is the only code that pushes `main`. The clock is an argument.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Where the lock and the record of every land attempt live. */
export const DEFAULT_LAND_DB = "var/land.db";

/** How long a lander may hold the lock before another may take it over. */
export const DEFAULT_LOCK_TTL_MS = 60 * 60 * 1000;

/** Where a target repository names its checks, read from `main`. */
export const CHECKS_PATH = ".loom/checks";

/**
 * Paths a candidate may not touch: policy, not code. A diff that edits the
 * checks, the workflows, or the gate's own script would grade itself.
 */
export const POLICY_PATHS: readonly string[] = [".loom/", ".github/workflows/", "checks"];

/**
 * Where the owner's approval lives. These paths are not refused whole; only a
 * change to an `approved:` line in them is (see `approvalsChanged`).
 */
export const APPROVAL_DIR = "plan/issues/";

/** The front matter key whose presence is the owner's word. */
export const APPROVAL_KEY = "approved";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

-- One row per repository. The row is the lock; \`token\` only grows, so a
-- lander that lost the lock can tell it no longer holds it.
CREATE TABLE IF NOT EXISTS land_lock (
  repo   TEXT    PRIMARY KEY,
  holder TEXT,
  token  INTEGER NOT NULL,
  until  INTEGER NOT NULL
);

-- Every attempt that got past the lock, with how it ended.
CREATE TABLE IF NOT EXISTS lands (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            INTEGER NOT NULL,
  repo          TEXT    NOT NULL,
  branch        TEXT    NOT NULL,
  outcome       TEXT    NOT NULL,   -- landed | rejected
  reason        TEXT,
  detail        TEXT,
  base_commit   TEXT,               -- the main commit the tree was tested on
  tested_tree   TEXT,
  landed_commit TEXT,
  passed        TEXT    NOT NULL,   -- JSON array: the checks that passed
  failed_check  TEXT
);
`;

/** Why a land did not happen. Each is a named refusal, never a silent skip. */
export type Reason =
  | "locked"
  | "lock-lost"
  | "missing-branch"
  | "nothing-to-land"
  | "policy"
  | "conflict"
  | "no-checks"
  | "checks-failed"
  | "moved"
  | "push-refused";

export type LandResult =
  | {
      landed: true;
      branch: string;
      base: string;
      testedTree: string;
      landedCommit: string;
      passed: string[];
      attempts: number;
    }
  | {
      landed: false;
      branch: string;
      reason: Reason;
      detail: string;
      failedCheck?: string;
      testedTree?: string;
      /** The whole output of the failing check, for a caller that wants more than `detail`. */
      output?: string;
    };

/** One row of the lander's record. */
export interface LandRecord {
  id: number;
  at: number;
  repo: string;
  branch: string;
  outcome: "landed" | "rejected";
  reason: string | null;
  detail: string | null;
  baseCommit: string | null;
  testedTree: string | null;
  landedCommit: string | null;
  passed: string[];
  failedCheck: string | null;
}

export interface LandOptions {
  /** The lander's own clone of the target repository. `land` never uses it for work. */
  repo: string;
  branch: string;
  /** The lock and the record. */
  db?: string;
  /** Who holds the lock, for the person who finds it held. */
  holder?: string;
  now: () => number;
  remote?: string;
  base?: string;
  lockTtlMs?: number;
  /** How many times `main` may move under one land before it is refused. */
  maxAttempts?: number;
  /** Per-check timeout. */
  checkTimeoutMs?: number;
  /**
   * Extra files this land refuses a diff to touch, on top of `POLICY_PATHS`.
   * Called with the base commit and the branch head; returns the offending
   * files. The fix loop uses it so a fix run cannot change the test setup.
   */
  guard?: (diff: { repo: string; base: string; head: string }) => string[];
  /** Runs after the checks pass and before the push. Tests move `main` here. */
  beforePush?: () => void;
}

/* ------------------------------------------------------------------ *
 * The lock: one row, taken in one transaction.
 * ------------------------------------------------------------------ */

/** The lock and the land record, in one SQLite file. One connection per lander. */
export class LandDb {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_LAND_DB): LandDb {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    return new LandDb(db);
  }

  close(): void {
    this.db.close();
  }

  /**
   * Take the lock for `repo`, or return null if another lander holds it.
   * Expiry is inclusive: at `until` the lock is already free to take.
   */
  take(repo: string, holder: string, ttlMs: number, now: number): number | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT holder, token, until FROM land_lock WHERE repo = ?")
        .get(repo);
      if (row !== undefined && row.holder !== null && now < Number(row.until)) {
        this.db.exec("COMMIT");
        return null;
      }
      const token = row === undefined ? 1 : Number(row.token) + 1;
      this.db
        .prepare(
          `INSERT INTO land_lock (repo, holder, token, until) VALUES (?, ?, ?, ?)
           ON CONFLICT (repo) DO UPDATE SET holder = excluded.holder,
             token = excluded.token, until = excluded.until`,
        )
        .run(repo, holder, token, now + ttlMs);
      this.db.exec("COMMIT");
      return token;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth reporting.
      }
      throw error;
    }
  }

  /** Does `token` still hold the lock at `now`? A takeover advances the token. */
  holds(repo: string, token: number, now: number): boolean {
    const row = this.db
      .prepare("SELECT holder, token, until FROM land_lock WHERE repo = ?")
      .get(repo);
    return (
      row !== undefined &&
      row.holder !== null &&
      Number(row.token) === token &&
      now < Number(row.until)
    );
  }

  /** Free the lock if `token` still holds it. A stale release changes nothing. */
  release(repo: string, token: number): void {
    this.db
      .prepare("UPDATE land_lock SET holder = NULL WHERE repo = ? AND token = ?")
      .run(repo, token);
  }

  /** Who holds the lock now, if anyone. */
  holder(repo: string, now: number): string | null {
    const row = this.db
      .prepare("SELECT holder, until FROM land_lock WHERE repo = ?")
      .get(repo);
    if (row === undefined || row.holder === null || now >= Number(row.until)) return null;
    return String(row.holder);
  }

  record(
    at: number,
    repo: string,
    branch: string,
    outcome: "landed" | "rejected",
    fields: {
      reason?: string;
      detail?: string;
      baseCommit?: string;
      testedTree?: string;
      landedCommit?: string;
      passed?: string[];
      failedCheck?: string;
    },
  ): void {
    this.db
      .prepare(
        `INSERT INTO lands (at, repo, branch, outcome, reason, detail, base_commit,
           tested_tree, landed_commit, passed, failed_check)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        at,
        repo,
        branch,
        outcome,
        fields.reason ?? null,
        fields.detail ?? null,
        fields.baseCommit ?? null,
        fields.testedTree ?? null,
        fields.landedCommit ?? null,
        JSON.stringify(fields.passed ?? []),
        fields.failedCheck ?? null,
      );
  }

  records(): LandRecord[] {
    const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
    return this.db
      .prepare("SELECT * FROM lands ORDER BY id")
      .all()
      .map((row) => ({
        id: Number(row.id),
        at: Number(row.at),
        repo: String(row.repo),
        branch: String(row.branch),
        outcome: row.outcome === "landed" ? "landed" : "rejected",
        reason: text(row.reason),
        detail: text(row.detail),
        baseCommit: text(row.base_commit),
        testedTree: text(row.tested_tree),
        landedCommit: text(row.landed_commit),
        passed: JSON.parse(String(row.passed)) as string[],
        failedCheck: text(row.failed_check),
      }));
  }
}

/* ------------------------------------------------------------------ *
 * git
 * ------------------------------------------------------------------ */

interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

const IDENTITY = ["-c", "user.name=loom", "-c", "user.email=loom@users.noreply.github.com"];

/**
 * Variables that point git at a repository. A lander run from inside a hook
 * inherits them, and they would send every command here to the wrong tree.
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

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of REPO_ENV) delete env[name];
  return env;
}

function git(cwd: string, args: readonly string[]): Ran {
  const ran = spawnSync("git", [...IDENTITY, ...args], {
    cwd,
    encoding: "utf8",
    env: cleanEnv(),
  });
  return { status: ran.status ?? -1, stdout: ran.stdout, stderr: ran.stderr };
}

function gitOk(cwd: string, args: readonly string[]): string {
  const ran = git(cwd, args);
  if (ran.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${ran.stderr.trim() || ran.stdout.trim()}`);
  }
  return ran.stdout.trim();
}

function revParse(cwd: string, spec: string): string | undefined {
  const ran = git(cwd, ["rev-parse", "--verify", "--quiet", spec]);
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/** A check line is a command; blank lines and `#` comments are not. */
export function parseChecks(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function tail(text: string, max = 2000): string {
  return text.length > max ? text.slice(text.length - max) : text;
}

/** Does this line of a diff state the approval key in the front matter? */
function approvalLine(line: string): boolean {
  return new RegExp(`^\\s*${APPROVAL_KEY}\\s*:`).test(line);
}

/**
 * Files under `plan/issues/` whose `approved:` line the candidate added,
 * removed or changed. The diff is read as text, so a front matter block added
 * or removed with its context is still caught; the working tree is never read.
 */
export function approvalsChanged(cwd: string, base: string, head: string): string[] {
  const diff = gitOk(cwd, ["diff", "--unified=0", `${base}...${head}`, "--", APPROVAL_DIR]);
  const files: string[] = [];
  let inFile = false;
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const path = line.slice(4).replace(/^b\//, "");
      file = path === "/dev/null" ? "" : path;
      inFile = false;
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("diff ")) continue;
    if ((line.startsWith("+") || line.startsWith("-")) && approvalLine(line.slice(1))) {
      inFile = true;
    }
    if (inFile && file !== "" && !files.includes(file)) files.push(file);
  }
  return files;
}

/**
 * Files the candidate changed since it left `base`, filtered to policy. The
 * forge on GitHub asks the same question of the pull request's diff, and reads
 * the answer from here rather than opening a second copy of it.
 */
export function policyTouched(cwd: string, base: string, head: string): string[] {
  const files = gitOk(cwd, ["diff", "--name-only", `${base}...${head}`])
    .split("\n")
    .filter((f) => f !== "");
  return files.filter((file) =>
    POLICY_PATHS.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)),
  );
}

/* ------------------------------------------------------------------ *
 * land
 * ------------------------------------------------------------------ */

/**
 * Land `options.branch` onto `main`, or say why not.
 *
 * Under the lock: fetch, merge `main` into the branch in a scratch worktree,
 * read `.loom/checks` from `main`'s commit, run it on the merged tree, and
 * push that exact commit. If `main` moved while the checks ran, merge again
 * and run them again; a stale tree is retested, never pushed.
 */
export function land(options: LandOptions): LandResult {
  const remote = options.remote ?? "origin";
  const base = options.base ?? "main";
  const branch = options.branch;
  const maxAttempts = options.maxAttempts ?? 3;
  const holder = options.holder ?? `lander-${process.pid}`;
  const lockId = gitOk(options.repo, ["remote", "get-url", remote]);

  const db = LandDb.open(options.db ?? DEFAULT_LAND_DB);
  const token = db.take(lockId, holder, options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS, options.now());
  if (token === null) {
    const by = db.holder(lockId, options.now());
    db.close();
    return {
      landed: false,
      branch,
      reason: "locked",
      detail: `${by ?? "another lander"} holds the lock on ${lockId}`,
    };
  }

  const scratch = mkdtempSync(join(tmpdir(), "loom-land-"));
  const tree = join(scratch, "tree");
  let worktree = false;

  const reject = (
    reason: Reason,
    detail: string,
    extra: {
      baseCommit?: string;
      testedTree?: string;
      passed?: string[];
      failedCheck?: string;
      output?: string;
    } = {},
  ): LandResult => {
    db.record(options.now(), lockId, branch, "rejected", { reason, detail, ...extra });
    return {
      landed: false,
      branch,
      reason,
      detail,
      ...(extra.failedCheck === undefined ? {} : { failedCheck: extra.failedCheck }),
      ...(extra.testedTree === undefined ? {} : { testedTree: extra.testedTree }),
      ...(extra.output === undefined ? {} : { output: extra.output }),
    };
  };

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (!db.holds(lockId, token, options.now())) {
        return reject("lock-lost", "the lock expired or was taken over; nothing was pushed");
      }

      gitOk(options.repo, ["fetch", "--quiet", remote]);
      const baseCommit = revParse(options.repo, `refs/remotes/${remote}/${base}^{commit}`);
      const head = revParse(options.repo, `refs/remotes/${remote}/${branch}^{commit}`);
      if (baseCommit === undefined) {
        return reject("missing-branch", `${remote}/${base} does not exist`);
      }
      if (head === undefined) {
        return reject("missing-branch", `${remote}/${branch} does not exist`);
      }
      if (git(options.repo, ["merge-base", "--is-ancestor", head, baseCommit]).status === 0) {
        return reject("nothing-to-land", `${branch} is already contained in ${base}`, {
          baseCommit,
        });
      }

      const touched = policyTouched(options.repo, baseCommit, head);
      if (touched.length > 0) {
        return reject(
          "policy",
          `the diff touches policy, which a candidate may not change: ${touched.join(", ")}`,
          { baseCommit },
        );
      }

      const approvals = approvalsChanged(options.repo, baseCommit, head);
      if (approvals.length > 0) {
        return reject(
          "policy",
          `the diff changes an ${APPROVAL_KEY}: line, which a candidate may not do; ` +
            `only a commit made outside the gate approves: ${approvals.join(", ")}`,
          { baseCommit },
        );
      }

      const guarded = options.guard?.({ repo: options.repo, base: baseCommit, head }) ?? [];
      if (guarded.length > 0) {
        return reject(
          "policy",
          `the diff touches files this land refuses: ${guarded.join(", ")}`,
          { baseCommit },
        );
      }

      // The checks come from main's commit, before the merge.
      const checksText = git(options.repo, ["show", `${baseCommit}:${CHECKS_PATH}`]);
      if (checksText.status !== 0) {
        return reject("no-checks", `${remote}/${base} has no ${CHECKS_PATH}`, { baseCommit });
      }
      const checks = parseChecks(checksText.stdout);
      if (checks.length === 0) {
        return reject("no-checks", `${CHECKS_PATH} on ${base} names no check`, { baseCommit });
      }

      // The merge happens in a scratch worktree, never in the lander's clone.
      if (worktree) {
        gitOk(options.repo, ["worktree", "remove", "--force", tree]);
        worktree = false;
      }
      gitOk(options.repo, ["worktree", "add", "--quiet", "--detach", tree, head]);
      worktree = true;

      const merged = git(tree, [
        "merge",
        "--no-ff",
        "--no-edit",
        "-m",
        `chore(land): merge ${base} into ${branch}`,
        baseCommit,
      ]);
      if (merged.status !== 0) {
        const files = git(tree, ["diff", "--name-only", "--diff-filter=U"])
          .stdout.split("\n")
          .filter((f) => f !== "");
        git(tree, ["merge", "--abort"]);
        return reject(
          "conflict",
          files.length > 0
            ? `merging ${base} into ${branch} conflicts in: ${files.join(", ")}`
            : `merging ${base} into ${branch} failed: ${tail(merged.stderr || merged.stdout)}`,
          { baseCommit },
        );
      }

      const testedCommit = gitOk(tree, ["rev-parse", "HEAD"]);
      const testedTree = gitOk(tree, ["rev-parse", "HEAD^{tree}"]);

      const passed: string[] = [];
      for (const check of checks) {
        const ran = spawnSync("sh", ["-c", check], {
          cwd: tree,
          encoding: "utf8",
          env: cleanEnv(),
          timeout: options.checkTimeoutMs ?? 30 * 60 * 1000,
        });
        if (ran.status !== 0) {
          const output = `${ran.stdout}${ran.stderr}`;
          return reject(
            "checks-failed",
            `check failed: ${check}\n${tail(output)}`,
            { baseCommit, testedTree, passed, failedCheck: check, output },
          );
        }
        passed.push(check);
      }

      options.beforePush?.();

      // If main moved while the checks ran, the tree that was tested is not
      // the tree that would land. Go round again under the same lock.
      gitOk(options.repo, ["fetch", "--quiet", remote]);
      if (revParse(options.repo, `refs/remotes/${remote}/${base}^{commit}`) !== baseCommit) {
        continue;
      }
      if (!db.holds(lockId, token, options.now())) {
        return reject("lock-lost", "the lock expired or was taken over; nothing was pushed", {
          baseCommit,
          testedTree,
        });
      }
      if (gitOk(tree, ["rev-parse", "HEAD"]) !== testedCommit) {
        throw new Error("the worktree moved after the checks ran");
      }

      // Plain push: git refuses anything that is not a descendant of main.
      const pushed = git(tree, ["push", "--quiet", remote, `${testedCommit}:refs/heads/${base}`]);
      if (pushed.status !== 0) {
        gitOk(options.repo, ["fetch", "--quiet", remote]);
        if (revParse(options.repo, `refs/remotes/${remote}/${base}^{commit}`) !== baseCommit) {
          continue;
        }
        return reject("push-refused", tail(pushed.stderr), { baseCommit, testedTree, passed });
      }

      db.record(options.now(), lockId, branch, "landed", {
        baseCommit,
        testedTree,
        landedCommit: testedCommit,
        passed,
      });
      return {
        landed: true,
        branch,
        base: baseCommit,
        testedTree,
        landedCommit: testedCommit,
        passed,
        attempts: attempt,
      };
    }
    return reject("moved", `${base} moved ${maxAttempts} times while the checks ran; nothing was pushed`);
  } finally {
    if (worktree) git(options.repo, ["worktree", "remove", "--force", tree]);
    rmSync(scratch, { recursive: true, force: true });
    db.release(lockId, token);
    db.close();
  }
}

/* ------------------------------------------------------------------ *
 * the command line
 * ------------------------------------------------------------------ */

export const LAND_USAGE =
  "usage: loom land BRANCH [--repo=PATH] [--remote=origin] [--base=main] [--db=PATH]";

export interface LandDeps {
  now: () => number;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** `loom land BRANCH`: exit 0 if it landed, 1 if it was refused, 2 on misuse. */
export function landCommand(argv: readonly string[], deps: LandDeps): number {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (const arg of argv) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match?.[1] !== undefined && match[2] !== undefined) flags[match[1]] = match[2];
    else if (arg.startsWith("--")) {
      deps.err(LAND_USAGE);
      return 2;
    } else positional.push(arg);
  }
  const [branch, ...extra] = positional;
  if (branch === undefined || extra.length > 0) {
    deps.err(LAND_USAGE);
    return 2;
  }

  try {
    const result = land({
      repo: flags.repo ?? ".",
      branch,
      now: deps.now,
      ...(flags.remote === undefined ? {} : { remote: flags.remote }),
      ...(flags.base === undefined ? {} : { base: flags.base }),
      ...(flags.db === undefined ? {} : { db: flags.db }),
    });
    if (result.landed) {
      deps.out(
        `landed ${result.branch} as ${result.landedCommit} (tree ${result.testedTree}, ` +
          `${result.passed.length} checks passed)`,
      );
      return 0;
    }
    deps.err(`refused ${result.branch}: ${result.reason}: ${result.detail}`);
    return 1;
  } catch (error) {
    deps.err(`loom land: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
