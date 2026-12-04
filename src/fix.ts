// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The fix loop: a red run or a red land becomes one new task, twice at most.
 *
 * Three rules hold here, and each is one place in this file:
 *
 *  - one fix task per failed head: `FixDb.decide` keys the attempt on
 *    (repo, issue, head) in one transaction, so a replayed failure is a
 *    duplicate, not a second task;
 *  - the task carries the failing command, the last 200 lines of its output,
 *    the issue's definition of done, and the rule that the checks belong to the
 *    repository (`fixTaskText`);
 *  - two attempts per issue, then `needs:human` and no more tasks. The third
 *    failure writes the label and nothing else.
 *
 * A fix run may not change the checks or the test setup. The land enforces it:
 * `fixGuard` is handed to `land` and refuses a diff, since the fix began, that
 * touches `FIX_PROTECTED`.
 *
 * Loom records; it does not judge. This file decides only whether another
 * attempt is allowed, never whether a fix is good. The clock is an argument.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Job } from "./core/index.ts";
import { parseIssue } from "./issue.ts";
import { CHECKS_PATH, land, POLICY_PATHS } from "./land.ts";
import type { LandOptions, LandResult } from "./land.ts";
import type { RunOutcome } from "./runner.ts";
import type { Jobs } from "./store.ts";

/** Where the attempts and the labels live, relative to the directory loom runs in. */
export const DEFAULT_FIX_DB = "var/fix.db";

/** Where a fix task's text is written, one file per task. */
export const FIX_TASKS_DIR = "var/fix";

/** How many fix tasks one issue may have. The next failure is `needs:human`. */
export const MAX_FIX_ATTEMPTS = 2;

/** How many lines of the failing output a fix task carries. */
export const OUTPUT_LINES = 200;

/** The label a person looks for. */
export const NEEDS_HUMAN = "needs:human";

/** A fix task runs ahead of ordinary work: a red branch is the oldest debt. */
export const FIX_PRIORITY = 100;

/**
 * Files and directories a fix may not touch: what the land already protects,
 * plus the test setup. A path ending in `/` is a directory prefix; any other
 * entry matches the path itself at the root.
 */
export const FIX_PROTECTED_PATHS: readonly string[] = [...POLICY_PATHS];

/** Test configuration, matched by file name at any depth. */
export const FIX_PROTECTED_NAMES: readonly string[] = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  ".eslintrc",
  ".eslintrc.json",
  ".eslintrc.js",
  "tsconfig.json",
  "jest.config.js",
  "jest.config.ts",
  "jest.config.mjs",
  "jest.config.cjs",
  "vitest.config.js",
  "vitest.config.ts",
  "vitest.config.mjs",
  "pytest.ini",
  "tox.ini",
  "conftest.py",
  ".rspec",
  "phpunit.xml",
  "phpunit.xml.dist",
  ".mocharc.json",
  ".mocharc.js",
  ".mocharc.yml",
  ".mocharc.yaml",
];

/* ------------------------------------------------------------------ *
 * the failure
 * ------------------------------------------------------------------ */

/** What failed, in the terms a fix task needs. */
export interface Failure {
  /** The issue whose work failed, as `plan/issues` names it. */
  issue: string;
  repo: string;
  /** The branch the fix continues on. */
  branch: string;
  /** The commit that failed. Attempts are counted per head. */
  head: string;
  /** The command that failed. */
  command: string;
  /** Everything it printed; the task keeps the last `OUTPUT_LINES` lines. */
  output: string;
}

/** The last `max` lines of `text`, without the trailing newline. */
export function tailLines(text: string, max: number = OUTPUT_LINES): string {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  return lines.slice(Math.max(0, lines.length - max)).join("\n");
}

/** Land refusals that are the candidate's fault. The others (a lock, a moved base) are not. */
const FIXABLE: ReadonlySet<string> = new Set(["checks-failed", "policy"]);

/**
 * A failed land as a `Failure`, or `undefined` when the land did not fail on
 * the candidate's account (it landed, or was locked, or `main` moved).
 */
export function failureFromLand(
  result: LandResult,
  context: { issue: string; repo: string; head: string },
): Failure | undefined {
  if (result.landed || !FIXABLE.has(result.reason)) return undefined;
  return {
    ...context,
    branch: result.branch,
    command:
      result.failedCheck ?? `loom land ${result.branch} (refused: ${result.reason})`,
    output: result.output ?? result.detail,
  };
}

/**
 * A failed run as a `Failure`, or `undefined` for a run that succeeded or that
 * failed for a reason no attempt settles: a configuration the deployment got
 * wrong, or a run that passed its own cap. The output is the run's log; the
 * head is the run's branch, or the job's base if the run left none.
 */
export function failureFromRun(
  outcome: RunOutcome,
  job: Job,
  context: { issue: string; command: string },
): Failure | undefined {
  if (outcome.outcome === "succeeded") return undefined;
  // A failure the deployment caused is not work: no task, no attempt spent.
  // Nor is a run that passed its cap: the next attempt starts where this one
  // stopped, spends the same way, and passes the same cap.
  if (outcome.reason === "configuration" || outcome.reason === "over-budget") {
    return undefined;
  }
  let output: string;
  try {
    output = readFileSync(outcome.logPath, "utf8");
  } catch {
    output = outcome.error ?? "the run left no log";
  }
  const head = git(outcome.worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return {
    issue: context.issue,
    repo: job.repo,
    branch: outcome.branch,
    head: head ?? job.base,
    command: context.command,
    output,
  };
}

/* ------------------------------------------------------------------ *
 * the task
 * ------------------------------------------------------------------ */

/** The issue's definition of done, or the whole brief when it states none. */
export function definitionOfDone(issueText: string): string {
  const done = parseIssue(issueText).sections["Definition of done"];
  if (done !== undefined && done.trim() !== "") return done.trim();
  return issueText.trim();
}

/**
 * The text of a fix task. Pure: the same failure and the same issue give the
 * same text, which is what lets a replayed failure be a no-op.
 */
export function fixTaskText(failure: Failure, issueText: string, attempt: number): string {
  const protectedList = [
    ...FIX_PROTECTED_PATHS.map((p) => `\`${p}\``),
    ...FIX_PROTECTED_NAMES.map((n) => `\`${n}\``),
  ].join(", ");
  return [
    `# Fix ${failure.issue}: attempt ${attempt} of ${MAX_FIX_ATTEMPTS}`,
    "",
    `The branch \`${failure.branch}\` at \`${failure.head}\` failed. Continue on that branch ` +
      "and make the failing command pass.",
    "",
    "## The rule",
    "",
    "The checks belong to the repository, not to this fix. Do not edit " +
      `\`${CHECKS_PATH}\`, the checks script, the workflows or the test configuration, ` +
      "and do not delete, skip or loosen a test to get green. The land refuses a diff " +
      `that touches them (${protectedList}).`,
    "",
    "## The failing command",
    "",
    "```sh",
    failure.command,
    "```",
    "",
    `## The last ${OUTPUT_LINES} lines of its output`,
    "",
    "```",
    tailLines(failure.output),
    "```",
    "",
    "## Definition of done",
    "",
    definitionOfDone(issueText),
    "",
  ].join("\n");
}

/* ------------------------------------------------------------------ *
 * the count and the label
 * ------------------------------------------------------------------ */

/** What `decide` found. */
export type Decision =
  | { kind: "attempt"; attempt: number; jobId: string }
  /** This head already has its fix task; nothing new is recorded. */
  | { kind: "duplicate"; attempt: number; jobId: string }
  /** Two attempts are spent. `labelled` is true only for the call that wrote the label. */
  | { kind: "needs-human"; attempts: number; labelled: boolean };

/** One recorded attempt. */
export interface Attempt {
  repo: string;
  issue: string;
  head: string;
  attempt: number;
  jobId: string;
  createdAt: number;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

-- One row per fix task. The key is the failed head: a replay is the same row.
CREATE TABLE IF NOT EXISTS fixes (
  repo       TEXT    NOT NULL,
  issue      TEXT    NOT NULL,
  head       TEXT    NOT NULL,
  attempt    INTEGER NOT NULL,
  job_id     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (repo, issue, head),
  UNIQUE (repo, issue, attempt)
);

-- The label. A row is never removed here; a person clears it.
CREATE TABLE IF NOT EXISTS labels (
  repo   TEXT    NOT NULL,
  issue  TEXT    NOT NULL,
  label  TEXT    NOT NULL,
  at     INTEGER NOT NULL,
  PRIMARY KEY (repo, issue, label)
);
`;

/** The id of the fix task for one failed head. Stable, so a retry enqueues the same job. */
export function fixJobId(issue: string, head: string): string {
  const safe = issue.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  return `fix-${safe}-${head.slice(0, 12)}`;
}

/** The attempts and the labels, in one SQLite file. */
export class FixDb {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_FIX_DB): FixDb {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    return new FixDb(db);
  }

  close(): void {
    this.db.close();
  }

  /**
   * Decide what a failure at `head` is allowed to cause, and record it, in one
   * transaction. This is the only place an attempt is counted.
   */
  decide(repo: string, issue: string, head: string, now: number): Decision {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const same = this.db
        .prepare("SELECT attempt, job_id FROM fixes WHERE repo = ? AND issue = ? AND head = ?")
        .get(repo, issue, head);
      if (same !== undefined) {
        this.db.exec("COMMIT");
        return { kind: "duplicate", attempt: Number(same.attempt), jobId: String(same.job_id) };
      }

      const spent = Number(
        this.db.prepare("SELECT COUNT(*) AS n FROM fixes WHERE repo = ? AND issue = ?").get(repo, issue)
          ?.n ?? 0,
      );
      if (spent >= MAX_FIX_ATTEMPTS) {
        const wrote = this.db
          .prepare("INSERT OR IGNORE INTO labels (repo, issue, label, at) VALUES (?, ?, ?, ?)")
          .run(repo, issue, NEEDS_HUMAN, now);
        this.db.exec("COMMIT");
        return { kind: "needs-human", attempts: spent, labelled: Number(wrote.changes) === 1 };
      }

      const attempt = spent + 1;
      const jobId = fixJobId(issue, head);
      this.db
        .prepare(
          "INSERT INTO fixes (repo, issue, head, attempt, job_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(repo, issue, head, attempt, jobId, now);
      this.db.exec("COMMIT");
      return { kind: "attempt", attempt, jobId };
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth reporting.
      }
      throw error;
    }
  }

  /** Every attempt on an issue, oldest first. */
  attempts(repo: string, issue: string): Attempt[] {
    return this.db
      .prepare(
        `SELECT repo, issue, head, attempt, job_id, created_at FROM fixes
          WHERE repo = ? AND issue = ? ORDER BY attempt`,
      )
      .all(repo, issue)
      .map((row) => ({
        repo: String(row.repo),
        issue: String(row.issue),
        head: String(row.head),
        attempt: Number(row.attempt),
        jobId: String(row.job_id),
        createdAt: Number(row.created_at),
      }));
  }

  /** The labels on an issue. */
  labels(repo: string, issue: string): string[] {
    return this.db
      .prepare("SELECT label FROM labels WHERE repo = ? AND issue = ? ORDER BY label")
      .all(repo, issue)
      .map((row) => String(row.label));
  }
}

/* ------------------------------------------------------------------ *
 * the loop
 * ------------------------------------------------------------------ */

export interface FixDeps {
  /** Where tasks go. */
  jobs: Jobs;
  db: FixDb;
  now: () => number;
  /** The directory the task file is written under (`var/fix/<id>.md`). */
  cwd?: string;
  /** The agent that runs the fix. */
  agent?: string;
}

/** What `onFailure` did. */
export type FixResult =
  | { kind: "enqueued"; job: Job; attempt: number; taskPath: string }
  | { kind: "duplicate"; job: Job; attempt: number; taskPath: string }
  | { kind: "needs-human"; attempts: number; labelled: boolean };

/**
 * A failure in, at most one task out. The attempt is recorded before the task
 * is enqueued, and the enqueue is idempotent on the task's id, so a crash
 * between the two is repaired by the replay: the duplicate branch enqueues the
 * same job again and the store keeps the one row.
 */
export async function onFailure(
  failure: Failure,
  issueText: string,
  deps: FixDeps,
): Promise<FixResult> {
  const now = deps.now();
  const decision = deps.db.decide(failure.repo, failure.issue, failure.head, now);
  if (decision.kind === "needs-human") return decision;

  const cwd = deps.cwd ?? process.cwd();
  const taskPath = resolve(cwd, FIX_TASKS_DIR, `${decision.jobId}.md`);
  mkdirSync(dirname(taskPath), { recursive: true });
  writeFileSync(taskPath, fixTaskText(failure, issueText, decision.attempt), "utf8");

  const job = await deps.jobs.enqueue({
    id: decision.jobId,
    source: `fix:${failure.issue}`,
    repo: failure.repo,
    // The fix starts from the commit that failed, so it continues that work.
    base: failure.head,
    task: taskPath,
    agent: deps.agent ?? "agent",
    priority: FIX_PRIORITY,
    createdAt: now,
  });
  return {
    kind: decision.kind === "attempt" ? "enqueued" : "duplicate",
    job,
    attempt: decision.attempt,
    taskPath,
  };
}

/* ------------------------------------------------------------------ *
 * the land refuses a fix that touches the checks
 * ------------------------------------------------------------------ */

/** Is `file` one a fix may not change? */
export function isProtected(file: string): boolean {
  if (FIX_PROTECTED_PATHS.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p))) {
    return true;
  }
  return FIX_PROTECTED_NAMES.includes(basename(file));
}

function git(cwd: string, args: readonly string[]): string | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"]) {
    delete env[name];
  }
  const ran = spawnSync("git", [...args], { cwd, encoding: "utf8", env });
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/**
 * The guard `land` runs for a fix. It looks at what the fix changed since the
 * head that failed, so the original work's own test files are not held against
 * it. If the failed head is no longer an ancestor (history was rewritten), it
 * looks at everything since `main` rather than trust a base it cannot see.
 */
export function fixGuard(failedHead: string): NonNullable<LandOptions["guard"]> {
  return ({ repo, base, head }) => {
    const ancestor =
      git(repo, ["merge-base", "--is-ancestor", failedHead, head]) !== undefined;
    const range = ancestor ? `${failedHead}..${head}` : `${base}...${head}`;
    const files = git(repo, ["diff", "--name-only", range]);
    if (files === undefined) return [`(cannot read the diff ${range})`];
    return files.split("\n").filter((f) => f !== "" && isProtected(f));
  };
}

/** `land` for a branch a fix task produced: the same land, with the fix's guard on. */
export function landFix(options: LandOptions, failedHead: string): LandResult {
  const own = options.guard;
  const fix = fixGuard(failedHead);
  return land({
    ...options,
    guard: (diff) => [...fix(diff), ...(own?.(diff) ?? [])],
  });
}

/** The path a fix task's text is written to, for a caller that has only the id. */
export function taskPathFor(cwd: string, jobId: string): string {
  return join(resolve(cwd), FIX_TASKS_DIR, `${jobId}.md`);
}
