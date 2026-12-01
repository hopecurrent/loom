// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The session: N issues, a concurrency, a deadline, and one sentence at the end.
 *
 * A session enqueues one job per issue and runs them through the runner, at
 * most `concurrency` at a time. The limit is one counter in one place: the
 * `Semaphore` below. When the work is over, or the deadline has passed, the
 * session closes exactly once and writes its sentence.
 *
 * The sentence is generated from state (the session record, the jobs in the
 * store, the rows in the ledger) by `sentence()`. No model composes it, and the
 * session decides nothing: a run that came back clean but was not landed is
 * "needs a decision", not "landed".
 *
 * The session lives in `var/session.db`, a file of its own, like the lander's.
 * Nothing here reads a clock: every function that needs the time is handed
 * `now`; only the command line passes `Date.now`.
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, globSync, mkdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_TTL_MS } from "./core/index.ts";
import type { Job, Lease } from "./core/index.ts";
import { checkIssueFile } from "./issue.ts";
import { DEFAULT_LAND_DB, land } from "./land.ts";
import type { LandResult } from "./land.ts";
import { DEFAULT_DB as LEDGER_DB, Ledger } from "./ledger.ts";
import { describeFix, healLand, healRun, resolveRepo, runJob, timeoutFromEnvironment } from "./runner.ts";
import type { RunOptions, RunOutcome } from "./runner.ts";
import { DEFAULT_DB as STORE_DB, Store } from "./store.ts";

/** Where the session record lives, relative to the directory loom runs in. */
export const DEFAULT_SESSION_DB = "var/session.db";

/** Where a closed session's sentence is appended, one file per session. */
export const DEFAULT_SESSIONS_DIR = "var/sessions";

/** Where a task file is looked for when an issue is named by its id. */
export const ISSUES_DIR = "plan/issues";

/** A refusal a person can act on. The command exits non-zero. */
export class SessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionError";
  }
}

/* ------------------------------------------------------------------ *
 * The semaphore: the one counter.
 * ------------------------------------------------------------------ */

/**
 * At most `limit` holders at once. `held` is the only count of runs in flight;
 * nothing else in this file counts them. A released slot goes to the oldest
 * waiter directly, so `held` never dips below the work that is waiting.
 */
export class Semaphore {
  readonly limit: number;
  private held = 0;
  private peakHeld = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new SessionError(`concurrency must be a whole number at least 1, got ${limit}`);
    }
    this.limit = limit;
  }

  /** How many slots are held now. */
  get inFlight(): number {
    return this.held;
  }

  /** The most slots ever held at once. */
  get peak(): number {
    return this.peakHeld;
  }

  acquire(): Promise<void> {
    if (this.held < this.limit) {
      this.take();
      return Promise.resolve();
    }
    return new Promise<void>((resolveWaiter) => {
      this.waiting.push(() => {
        this.take();
        resolveWaiter();
      });
    });
  }

  release(): void {
    if (this.held === 0) throw new SessionError("released a slot that was not held");
    this.held -= 1;
    this.waiting.shift()?.();
  }

  private take(): void {
    this.held += 1;
    if (this.held > this.peakHeld) this.peakHeld = this.held;
  }
}

/* ------------------------------------------------------------------ *
 * Pure rules: ETA, duration, classification, the sentence.
 * ------------------------------------------------------------------ */

/**
 * When the batch should be done, in ms from now: the issues still to run, in
 * waves of `concurrency`, each the length of the mean finished run. Unknown
 * until one run has finished.
 */
export function eta(remaining: number, concurrency: number, meanRunMs: number | null): number | null {
  if (remaining <= 0) return 0;
  if (meanRunMs === null) return null;
  return Math.ceil(remaining / Math.max(1, concurrency)) * meanRunMs;
}

/** `--deadline 4h`: a whole number and a unit, `ms`, `s`, `m`, `h` or `d`. */
export function parseDuration(text: string): number {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(text.trim());
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new SessionError(`a duration is a whole number and a unit (ms, s, m, h, d), got "${text}"`);
  }
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]] ?? 1;
  const ms = Number(match[1]) * unit;
  if (!Number.isSafeInteger(ms) || ms < 1) {
    throw new SessionError(`a duration must be at least 1 ms and in range, got "${text}"`);
  }
  return ms;
}

/** `1h 2m`, `4m 5s`, `12s`: two units at most, never a fraction. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

/** Whole micro-USD as dollars to four places, with no float in the money. */
export function formatUsd(microUsd: number): string {
  const ticks = Math.round(microUsd / 100);
  const dollars = Math.floor(ticks / 10_000);
  return `$${dollars}.${String(ticks % 10_000).padStart(4, "0")}`;
}

export type Outcome = "landed" | "failed" | "decision";

/** What the session recorded about one issue. */
export interface IssueRecord {
  issue: string;
  jobId: string;
  path: string;
  outcome: Outcome | null;
  detail: string | null;
  startedAt: number | null;
  endedAt: number | null;
}

export interface SessionRecord {
  id: string;
  state: "open" | "closed";
  repo: string;
  base: string;
  concurrency: number;
  startedAt: number;
  deadlineAt: number | null;
  closedAt: number | null;
  sentence: string | null;
  notifyError: string | null;
}

/** An issue as the sentence reads it. `pending` appears only while open. */
export interface Verdict {
  issue: string;
  kind: Outcome | "pending";
  detail: string;
}

/** One line: no newlines, no runs of space, so a reason cannot break the sentence. */
function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Decide where one issue stands. A recorded outcome wins; otherwise the job's
 * state in the store speaks. `closing` turns "still queued" and "still running"
 * into a question for the owner, since nothing more will happen to them.
 */
export function classify(record: IssueRecord, job: Job | undefined, closing: boolean): Verdict {
  const { issue } = record;
  if (record.outcome !== null) return { issue, kind: record.outcome, detail: record.detail ?? "" };
  if (job === undefined) return { issue, kind: "decision", detail: "the job is not in the store" };
  switch (job.state) {
    case "succeeded":
      return { issue, kind: "decision", detail: "the run succeeded and nothing recorded a landing" };
    case "failed":
      return { issue, kind: "failed", detail: "the run failed" };
    case "lost":
      return {
        issue,
        kind: "failed",
        detail: `lost its lease ${job.attempts} time${job.attempts === 1 ? "" : "s"}`,
      };
    case "cancelled":
      return { issue, kind: "decision", detail: "the job was cancelled" };
    case "queued":
      return closing
        ? { issue, kind: "decision", detail: "never started" }
        : { issue, kind: "pending", detail: "queued" };
    case "leased":
    case "running":
      return closing
        ? { issue, kind: "decision", detail: "still running when the session closed" }
        : { issue, kind: "pending", detail: "running" };
  }
}

export interface SentenceInput {
  session: Pick<SessionRecord, "id" | "concurrency" | "startedAt" | "deadlineAt">;
  verdicts: readonly Verdict[];
  microUsd: number;
  /** The close time when closed, else the time of reading. */
  at: number;
  closed: boolean;
  /** Mean length of the runs that have finished, if any. */
  meanRunMs: number | null;
}

/**
 * The sentence. It is a function of its input and nothing else: the same state
 * gives the same bytes.
 */
export function sentence(input: SentenceInput): string {
  const { session, verdicts, at, closed } = input;
  const group = (kind: Verdict["kind"]): Verdict[] => verdicts.filter((v) => v.kind === kind);
  const list = (items: Verdict[], withReason: boolean): string =>
    items
      .map((v) => (withReason && v.detail !== "" ? `${v.issue}: ${oneLine(v.detail)}` : v.issue))
      .join(withReason ? "; " : ", ");

  const parts: string[] = [];
  const landed = group("landed");
  const failed = group("failed");
  const decision = group("decision");
  const pending = group("pending");
  if (landed.length > 0) parts.push(`${landed.length} landed (${list(landed, false)})`);
  if (failed.length > 0) parts.push(`${failed.length} failed (${list(failed, true)})`);
  if (decision.length > 0) {
    const verb = decision.length === 1 ? "needs" : "need";
    parts.push(`${decision.length} ${verb} a decision (${list(decision, true)})`);
  }
  if (pending.length > 0) parts.push(`${pending.length} still to finish (${list(pending, true)})`);

  const count = `${verdicts.length} issue${verdicts.length === 1 ? "" : "s"}`;
  const cost = `Cost ${formatUsd(input.microUsd)}.`;
  const elapsed = formatDuration(at - session.startedAt);
  if (closed) {
    return `Session ${session.id} closed after ${elapsed}: ${count}, ${parts.join("; ")}. ${cost}`;
  }

  const left = eta(pending.length, session.concurrency, input.meanRunMs);
  let when = "ETA unknown";
  if (left !== null) {
    when = `ETA ${formatDuration(left)}`;
    if (session.deadlineAt !== null && at + left >= session.deadlineAt) when += ", past the deadline";
  }
  const deadline =
    session.deadlineAt === null
      ? ""
      : `, deadline in ${formatDuration(Math.max(0, session.deadlineAt - at))}`;
  return `Session ${session.id} is open after ${elapsed}: ${count}, ${parts.join("; ")}. ${when}${deadline}. ${cost}`;
}

/* ------------------------------------------------------------------ *
 * The record.
 * ------------------------------------------------------------------ */

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

-- One row per session. 'closed' is written once, by the UPDATE that finds it open.
CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT    PRIMARY KEY,
  state        TEXT    NOT NULL CHECK (state IN ('open', 'closed')),
  repo         TEXT    NOT NULL,
  base         TEXT    NOT NULL,
  concurrency  INTEGER NOT NULL CHECK (concurrency >= 1),
  started_at   INTEGER NOT NULL,
  deadline_at  INTEGER,
  closed_at    INTEGER,
  sentence     TEXT,
  notify_error TEXT
);

-- One row per issue in a session. The outcome is what the session saw happen.
CREATE TABLE IF NOT EXISTS session_issues (
  session_id TEXT    NOT NULL REFERENCES sessions (id),
  issue      TEXT    NOT NULL,
  job_id     TEXT    NOT NULL,
  path       TEXT    NOT NULL,
  outcome    TEXT    CHECK (outcome IN ('landed', 'failed', 'decision')),
  detail     TEXT,
  started_at INTEGER,
  ended_at   INTEGER,
  PRIMARY KEY (session_id, issue)
);
`;

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function nullableNum(value: unknown): number | null {
  return value === null || value === undefined ? null : num(value);
}

function nullableStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The session record, open. One writer per process. */
export class SessionDb {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_SESSION_DB): SessionDb {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    return new SessionDb(db);
  }

  close(): void {
    this.db.close();
  }

  /** Write a session and its issues together, or refuse if the id is taken. */
  create(
    session: Omit<SessionRecord, "state" | "closedAt" | "sentence" | "notifyError">,
    issues: readonly Pick<IssueRecord, "issue" | "jobId" | "path">[],
  ): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.get(session.id) !== undefined) {
        throw new SessionError(`session ${session.id} already exists`);
      }
      this.db
        .prepare(
          `INSERT INTO sessions (id, state, repo, base, concurrency, started_at, deadline_at)
           VALUES (?, 'open', ?, ?, ?, ?, ?)`,
        )
        .run(
          session.id,
          session.repo,
          session.base,
          session.concurrency,
          session.startedAt,
          session.deadlineAt,
        );
      const insert = this.db.prepare(
        "INSERT INTO session_issues (session_id, issue, job_id, path) VALUES (?, ?, ?, ?)",
      );
      for (const issue of issues) insert.run(session.id, issue.issue, issue.jobId, issue.path);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Take back a session whose jobs could not be enqueued. Only an open one, only unstarted. */
  discard(id: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM session_issues WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE id = ? AND state = 'open'").run(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  get(id: string): SessionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    if (row === undefined) return undefined;
    return {
      id: String(row.id),
      state: row.state === "closed" ? "closed" : "open",
      repo: String(row.repo),
      base: String(row.base),
      concurrency: num(row.concurrency),
      startedAt: num(row.started_at),
      deadlineAt: nullableNum(row.deadline_at),
      closedAt: nullableNum(row.closed_at),
      sentence: nullableStr(row.sentence),
      notifyError: nullableStr(row.notify_error),
    };
  }

  issues(id: string): IssueRecord[] {
    return this.db
      .prepare("SELECT * FROM session_issues WHERE session_id = ? ORDER BY rowid ASC")
      .all(id)
      .map((row) => ({
        issue: String(row.issue),
        jobId: String(row.job_id),
        path: String(row.path),
        outcome: row.outcome === null ? null : (String(row.outcome) as Outcome),
        detail: nullableStr(row.detail),
        startedAt: nullableNum(row.started_at),
        endedAt: nullableNum(row.ended_at),
      }));
  }

  markStarted(id: string, issue: string, at: number): void {
    this.db
      .prepare("UPDATE session_issues SET started_at = ? WHERE session_id = ? AND issue = ?")
      .run(at, id, issue);
  }

  /** Record what happened to an issue. The first outcome stands; a second is ignored. */
  settle(
    id: string,
    issue: string,
    outcome: Outcome,
    detail: string,
    startedAt: number,
    endedAt: number,
  ): void {
    this.db
      .prepare(
        `UPDATE session_issues
            SET outcome = ?, detail = ?, started_at = ?, ended_at = ?
          WHERE session_id = ? AND issue = ? AND outcome IS NULL`,
      )
      .run(outcome, detail, startedAt, endedAt, id, issue);
  }

  /**
   * Close the session. True for the one caller whose update found it open; every
   * other caller gets false and must do nothing more. This is the whole of
   * "a session closes exactly once".
   */
  closeOnce(id: string, at: number, text: string): boolean {
    const changed = this.db
      .prepare(
        "UPDATE sessions SET state = 'closed', closed_at = ?, sentence = ? WHERE id = ? AND state = 'open'",
      )
      .run(at, text, id);
    return Number(changed.changes) === 1;
  }

  setNotifyError(id: string, message: string): void {
    this.db.prepare("UPDATE sessions SET notify_error = ? WHERE id = ?").run(message, id);
  }
}

/* ------------------------------------------------------------------ *
 * Reading the state into a sentence.
 * ------------------------------------------------------------------ */

/** What a session needs from the store. `Store` supplies it. */
export interface SessionJobs {
  job(id: string): Promise<Job | undefined>;
}

/** The sentence for a session as it stands, from the record, the store and the ledger. */
export async function readSentence(
  db: SessionDb,
  jobs: SessionJobs,
  ledger: Ledger,
  id: string,
  at: number,
  closing: boolean,
): Promise<{ text: string; verdicts: Verdict[] }> {
  const session = db.get(id);
  if (session === undefined) throw new SessionError(`no session "${id}"`);
  const issues = db.issues(id);

  const verdicts: Verdict[] = [];
  for (const record of issues) {
    verdicts.push(classify(record, await jobs.job(record.jobId), closing));
  }

  const spans = issues
    .filter((r) => r.startedAt !== null && r.endedAt !== null)
    .map((r) => (r.endedAt ?? 0) - (r.startedAt ?? 0));
  const meanRunMs =
    spans.length === 0 ? null : Math.round(spans.reduce((a, b) => a + b, 0) / spans.length);

  const microUsd = ledger
    .runs()
    .filter((run) => run.sessionId === id)
    .reduce((sum, run) => sum + run.microUsd, 0);

  const closed = session.state === "closed";
  const text = sentence({
    session,
    verdicts,
    microUsd,
    at: closed ? (session.closedAt ?? at) : at,
    closed: closing || closed,
    meanRunMs,
  });
  return { text, verdicts };
}

/* ------------------------------------------------------------------ *
 * Starting, running, closing.
 * ------------------------------------------------------------------ */

export interface LandOutcome {
  landed: boolean;
  /** Why not, when `landed` is false. */
  reason?: string;
  /**
   * What `land` returned, when the lander has it. A `checks-failed` or `policy`
   * refusal with a result carries the failing command and its output into the
   * fix task; without one the task has only the reason.
   */
  result?: LandResult;
}

export interface SessionDeps {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** Replaces the runner, for a test. */
  run?: (job: Job, lease: Lease, options: RunOptions) => Promise<RunOutcome>;
  /**
   * Lands a branch that ran clean. Called one at a time. Without one, a clean
   * run is recorded as needing a decision: the session does not land by itself.
   */
  land?: (job: Job) => Promise<LandOutcome>;
}

/** What the dispatcher's lander needs to push and land one candidate. */
export interface LanderOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  now: () => number;
  remote?: string;
  db?: string;
  holder?: string;
}

/** Variables that point git at another repository; a push must not inherit them. */
const GIT_REPO_ENV = [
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

function pushEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, GIT_TERMINAL_PROMPT: "0" };
  for (const name of GIT_REPO_ENV) delete env[name];
  return env;
}

/** The sentence detail for a refusal: its reason, and the check that failed when one did. */
function landDetail(verdict: LandOutcome): string {
  const refused = verdict.result !== undefined && !verdict.result.landed ? verdict.result : undefined;
  const reason = verdict.reason ?? refused?.reason ?? "refused";
  const check = refused?.failedCheck;
  return check === undefined ? `not landed: ${reason}` : `not landed: ${reason}: ${check}`;
}

/**
 * The dispatcher's lander: push the candidate branch with the dispatcher's
 * credential, then land that branch. The run never holds this credential.
 */
export async function landWithPush(job: Job, options: LanderOptions): Promise<LandOutcome> {
  const repo = resolveRepo(job.repo, options.cwd);
  const branch = `job/${job.id}`;
  const remote = options.remote ?? "origin";
  const pushed = spawnSync(
    "git",
    ["-C", repo, "push", "--quiet", remote, `refs/heads/${branch}:refs/heads/${branch}`],
    { encoding: "utf8", env: pushEnvironment(options.env ?? process.env) },
  );
  if (pushed.error !== undefined || pushed.status !== 0) {
    const why =
      pushed.error?.message ?? (pushed.stderr.trim() || `exit ${pushed.status ?? "none"}`);
    return { landed: false, reason: `push-refused: ${oneLine(why)}` };
  }

  const result = land({
    repo,
    branch,
    db: options.db ?? join(options.cwd, DEFAULT_LAND_DB),
    holder: options.holder ?? `session-${job.id}`,
    base: job.base,
    remote,
    now: options.now,
  });
  return result.landed
    ? { landed: true, result }
    : { landed: false, reason: result.reason, result };
}

export interface StartOptions {
  /** Issue ids or task file paths, in the order given. */
  issues: readonly string[];
  concurrency: number;
  /** How long the session may start work, in ms from its start. */
  deadlineMs?: number;
  /** The repository the jobs run in: a path, or a name `loom run` resolves. */
  repo?: string;
  base?: string;
  id?: string;
  project?: string;
  agent?: string;
}

export interface Resolved {
  issue: string;
  path: string;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Find the task file for each issue and run it through the issue gate. Every
 * problem is named; the caller refuses to start if there is one.
 */
export function resolveIssues(
  names: readonly string[],
  cwd: string,
): { resolved: Resolved[]; problems: string[] } {
  const resolved: Resolved[] = [];
  const problems: string[] = [];
  if (names.length === 0) problems.push("a session needs at least one issue");

  for (const name of names) {
    let path: string | undefined;
    if (name.includes("/") || name.endsWith(".md")) {
      path = isAbsolute(name) ? name : resolve(cwd, name);
      if (!isFile(path)) {
        problems.push(`issue ${name}: no such file ${path}`);
        continue;
      }
    } else {
      const exact = resolve(cwd, ISSUES_DIR, `${name}.md`);
      if (isFile(exact)) {
        path = exact;
      } else {
        const found = globSync(`${name}-*.md`, { cwd: resolve(cwd, ISSUES_DIR) }).sort();
        if (found.length > 1) {
          problems.push(`issue ${name}: ambiguous, matches ${found.join(", ")}`);
          continue;
        }
        const only = found[0];
        if (only === undefined) {
          problems.push(`issue ${name}: no task file ${ISSUES_DIR}/${name}.md`);
          continue;
        }
        path = resolve(cwd, ISSUES_DIR, only);
      }
    }

    const issue = basename(path).replace(/\.md$/, "");
    if (!SAFE_ID.test(issue) || issue.includes("..") || issue.endsWith(".lock")) {
      problems.push(`issue ${name}: "${issue}" cannot name a job: letters, digits, dot, dash and underscore only`);
      continue;
    }
    if (resolved.some((r) => r.issue === issue)) {
      problems.push(`issue ${name}: listed twice`);
      continue;
    }
    const report = checkIssueFile(path);
    if (!report.ok) {
      problems.push(`issue ${name}: ${report.problems.join("; ")}`);
      continue;
    }
    resolved.push({ issue, path });
  }
  return { resolved, problems };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A session id from the time it starts: `s20261129-101500`. */
export function sessionIdAt(at: number): string {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");
  return `s${stamp}`;
}

function failureReason(result: RunOutcome): string {
  if (result.error !== null) return result.error;
  if (result.timedOut) return `timed out after ${formatDuration(result.elapsedMs)}`;
  if (result.signal !== null) return `killed by ${result.signal}`;
  if (result.exitCode !== null && result.exitCode !== 0) return `exit ${result.exitCode}`;
  return "the run failed";
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface Closed {
  /** False when the session was already closed and this call did nothing. */
  closed: boolean;
  sentence: string;
  /** True when every issue landed. */
  clean: boolean;
}

/**
 * Close a session: write the sentence once, append it to
 * `var/sessions/<id>.md`, and hand it to `NOTIFY_CMD` if one is set. A second
 * call finds the session closed and does none of it.
 */
export async function closeSession(
  id: string,
  deps: {
    db: SessionDb;
    jobs: SessionJobs;
    ledger: Ledger;
    cwd: string;
    env: NodeJS.ProcessEnv;
    now: number;
    err?: (line: string) => void;
  },
): Promise<Closed> {
  const { db } = deps;
  const { text, verdicts } = await readSentence(db, deps.jobs, deps.ledger, id, deps.now, true);
  const clean = verdicts.every((v) => v.kind === "landed");
  if (!db.closeOnce(id, deps.now, text)) {
    return { closed: false, sentence: db.get(id)?.sentence ?? text, clean };
  }

  const dir = resolve(deps.cwd, DEFAULT_SESSIONS_DIR);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `${id}.md`), `${text}\n`, "utf8");

  const command = deps.env.NOTIFY_CMD?.trim();
  if (command !== undefined && command !== "") {
    // NOTIFY_CMD is trusted configuration; the sentence is quoted, so it cannot
    // become shell syntax.
    const ran = spawnSync(`${command} ${shellQuote(text)}`, [], {
      cwd: deps.cwd,
      env: deps.env,
      shell: true,
      encoding: "utf8",
      timeout: 30_000,
    });
    if (ran.error !== undefined || ran.status !== 0) {
      const why = ran.error?.message ?? `exit ${ran.status ?? "none"}: ${ran.stderr.trim()}`;
      const message = oneLine(`NOTIFY_CMD failed: ${why}`);
      db.setNotifyError(id, message);
      deps.err?.(`loom session: ${message}`);
    }
  }
  return { closed: true, sentence: text, clean };
}

/**
 * Validate, enqueue, run, close. Nothing is written until every issue has
 * been found and has passed the issue gate: a session with a missing issue
 * refuses to start.
 */
export async function startSession(options: StartOptions, deps: SessionDeps = {}): Promise<Closed> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const out = deps.out ?? (() => undefined);
  const err = deps.err ?? (() => undefined);
  const run = deps.run ?? runJob;

  const semaphore = new Semaphore(options.concurrency);
  const { resolved, problems } = resolveIssues(options.issues, cwd);
  const repo = options.repo ?? cwd;
  try {
    resolveRepo(repo, cwd);
  } catch (error) {
    problems.push((error as Error).message);
  }
  const startedAt = now();
  const id = options.id ?? sessionIdAt(startedAt);
  if (!SAFE_ID.test(id) || id.includes("..")) {
    problems.push(`session id "${id}" is not usable: letters, digits, dot, dash and underscore only`);
  }
  if (problems.length > 0) {
    throw new SessionError(`refusing to start:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  }

  const base = options.base ?? "main";
  const deadlineAt = options.deadlineMs === undefined ? null : startedAt + options.deadlineMs;
  const issues = resolved.map((r) => ({ ...r, jobId: `${id}-${r.issue}` }));
  const byJob = new Map(issues.map((r) => [r.jobId, r]));

  const db = SessionDb.open(join(cwd, DEFAULT_SESSION_DB));
  const store = Store.open(join(cwd, STORE_DB));
  const ledger = Ledger.open(join(cwd, LEDGER_DB));
  try {
    db.create(
      { id, repo, base, concurrency: options.concurrency, startedAt, deadlineAt },
      issues.map((r) => ({ issue: r.issue, jobId: r.jobId, path: r.path })),
    );
    try {
      await store.transaction(async (tx) => {
        for (const r of issues) {
          await tx.enqueue({
            id: r.jobId,
            source: `session:${id}`,
            repo,
            base,
            task: r.path,
            agent: options.agent ?? "agent",
            createdAt: startedAt,
          });
        }
      });
    } catch (error) {
      db.discard(id);
      throw error;
    }
    out(
      `session ${id}: ${issues.length} issue${issues.length === 1 ? "" : "s"}, ` +
        `concurrency ${options.concurrency}` +
        (deadlineAt === null ? "" : `, deadline ${new Date(deadlineAt).toISOString()}`),
    );

    const worker = `session-${id}`;
    const ttlMs = DEFAULT_TTL_MS;
    const configuredTimeout = timeoutFromEnvironment(env);
    const inflight = new Set<Promise<void>>();
    let landChain: Promise<unknown> = Promise.resolve();
    let dispatched = 0;
    const pastDeadline = (): boolean => deadlineAt !== null && now() >= deadlineAt;

    const execute = async (job: Job, lease: Lease): Promise<void> => {
      const mine = byJob.get(job.id);
      const startedRun = now();
      if (mine !== undefined) db.markStarted(id, mine.issue, startedRun);

      // A run may not outlive the deadline.
      let timeoutMs = configuredTimeout === 0 ? Number.POSITIVE_INFINITY : configuredTimeout;
      if (deadlineAt !== null) timeoutMs = Math.min(timeoutMs, Math.max(1, deadlineAt - startedRun));
      let result: RunOutcome;
      try {
        result = await run(job, lease, {
          cwd,
          env,
          timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 0,
          ttlMs,
          project: options.project,
          sessionId: mine === undefined ? null : id,
          now,
          jobs: store,
          ledger,
        });
      } catch (error) {
        const message = oneLine(error instanceof Error ? error.message : String(error));
        // Give custody back as a failure rather than leave a lease to expire.
        await store.finish(job.id, lease.fence, "failed", now()).catch(() => false);
        if (mine !== undefined) db.settle(id, mine.issue, "failed", message, startedRun, now());
        out(`run ${job.id} failed: ${message}`);
        return;
      }
      out(`run ${job.id} ${result.outcome} exit=${result.exitCode ?? "-"} ms=${result.elapsedMs}`);
      const heals = { cwd, env, jobs: store, now };
      const healed = (fix: Awaited<ReturnType<typeof healRun>>): void => {
        if (fix !== undefined) out(describeFix(job, fix));
      };
      const healFailed = (error: unknown): void => {
        err(`loom session: fix: ${error instanceof Error ? error.message : String(error)}`);
      };
      // A failed run heals here, so a batch does not wait for a person; a
      // stale fence or a success enqueues nothing (see `healRun`).
      await healRun(result, job, heals).then(healed, healFailed);
      if (mine === undefined) return;

      let outcome: Outcome;
      let detail: string;
      if (result.outcome === "failed") {
        outcome = "failed";
        detail = failureReason(result);
      } else if (result.finished === false) {
        outcome = "failed";
        detail = "the result was refused: the fence was stale";
      } else if (result.ledgerError !== null) {
        outcome = "decision";
        detail = `ran clean but its ledger row was refused: ${result.ledgerError}`;
      } else if (deps.land === undefined) {
        outcome = "decision";
        detail = `ran clean on ${result.branch}; not landed`;
      } else {
        const lander = deps.land;
        // One lander at a time: each land waits for the one before it.
        const landed = landChain.then(() => lander(job));
        landChain = landed.catch(() => undefined);
        try {
          const verdict = await landed;
          const refused: LandResult | undefined =
            verdict.result ??
            (verdict.reason === undefined
              ? undefined
              : {
                  landed: false,
                  branch: result.branch,
                  reason: verdict.reason as Extract<LandResult, { landed: false }>["reason"],
                  detail: verdict.reason,
                });
          if (!verdict.landed && refused !== undefined) {
            await healLand(refused, job, result.worktree, heals).then(healed, healFailed);
          }
          outcome = verdict.landed ? "landed" : "decision";
          detail = verdict.landed ? "" : landDetail(verdict);
        } catch (error) {
          outcome = "decision";
          detail = `not landed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      db.settle(id, mine.issue, outcome, oneLine(detail), result.startedAt, result.endedAt);
    };

    while (dispatched < issues.length && !pastDeadline()) {
      await semaphore.acquire();
      if (pastDeadline()) {
        semaphore.release();
        break;
      }
      // The per-repo cap is the session's own: it must not hide a slot it granted.
      const lease = await store.claim(worker, ttlMs, now(), { maxPerRepo: options.concurrency });
      if (lease === null) {
        semaphore.release();
        if (inflight.size === 0) break;
        await Promise.race(inflight);
        continue;
      }
      const job = await store.job(lease.jobId);
      if (job === undefined) {
        semaphore.release();
        err(`loom session: claimed ${lease.jobId} but the store has no such job`);
        continue;
      }
      if (byJob.has(job.id)) dispatched += 1;
      const running: Promise<void> = execute(job, lease)
        .catch((error: unknown) => {
          err(`loom session: ${error instanceof Error ? error.message : String(error)}`);
        })
        .finally(() => {
          inflight.delete(running);
          semaphore.release();
        });
      inflight.add(running);
    }
    await Promise.all(inflight);

    const closed = await closeSession(id, { db, jobs: store, ledger, cwd, env, now: now(), err });
    return closed;
  } finally {
    ledger.close();
    store.close();
    db.close();
  }
}

/** The sentence for `session show`: frozen once closed, from state while open. */
export async function showSession(id: string, deps: SessionDeps = {}): Promise<string> {
  const cwd = deps.cwd ?? process.cwd();
  const now = deps.now ?? Date.now;
  // Reading must not create a record: no file means no such session.
  if (!existsSync(join(cwd, DEFAULT_SESSION_DB))) throw new SessionError(`no session "${id}"`);
  const db = SessionDb.open(join(cwd, DEFAULT_SESSION_DB));
  const store = Store.open(join(cwd, STORE_DB));
  const ledger = Ledger.open(join(cwd, LEDGER_DB));
  try {
    const session = db.get(id);
    if (session === undefined) throw new SessionError(`no session "${id}"`);
    if (session.state === "closed" && session.sentence !== null) return session.sentence;
    return (await readSentence(db, store, ledger, id, now(), false)).text;
  } finally {
    ledger.close();
    store.close();
    db.close();
  }
}

/* ------------------------------------------------------------------ *
 * The command line.
 * ------------------------------------------------------------------ */

export const SESSION_USAGE = `usage: loom session start --issues=a,b,c [--concurrency=N] [--deadline=4h] [--repo=PATH] [--base=main] [--id=ID] [--project=NAME]
       loom session show ID`;

const VALUE_FLAGS = new Set(["issues", "concurrency", "deadline", "repo", "base", "id", "project", "agent"]);

/** `--flag=value` or `--flag value`. Anything else with `--` is refused. */
function parseFlags(argv: readonly string[]): { positional: string[]; flags: Map<string, string> } {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!VALUE_FLAGS.has(name)) throw new SessionError(`unknown flag --${name}`);
    let value: string | undefined;
    if (eq !== -1) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) {
      throw new SessionError(`--${name} needs a value`);
    }
    flags.set(name, value);
  }
  return { positional, flags };
}

/** `loom session start|show`. Exit 0 when every issue landed, 1 when not, 2 on a refusal. */
export async function sessionCommand(argv: readonly string[], deps: SessionDeps = {}): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const [verb, ...rest] = argv;
  try {
    const { positional, flags } = parseFlags(rest);
    if (verb === "show") {
      const id = positional[0];
      if (id === undefined || positional.length > 1) throw new SessionError(SESSION_USAGE);
      out(await showSession(id, deps));
      return 0;
    }
    if (verb !== "start" || positional.length > 0) throw new SessionError(SESSION_USAGE);

    const issues = (flags.get("issues") ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "");
    const concurrencyText = flags.get("concurrency") ?? "1";
    if (!/^\d+$/.test(concurrencyText)) {
      throw new SessionError(`--concurrency must be a whole number, got "${concurrencyText}"`);
    }
    const deadline = flags.get("deadline");
    const result = await startSession(
      {
        issues,
        concurrency: Number(concurrencyText),
        ...(deadline === undefined ? {} : { deadlineMs: parseDuration(deadline) }),
        ...(flags.has("repo") ? { repo: flags.get("repo") } : {}),
        ...(flags.has("base") ? { base: flags.get("base") } : {}),
        ...(flags.has("id") ? { id: flags.get("id") } : {}),
        ...(flags.has("project") ? { project: flags.get("project") } : {}),
        ...(flags.has("agent") ? { agent: flags.get("agent") } : {}),
      },
      { ...deps, out, err },
    );
    out(result.sentence);
    return result.clean ? 0 : 1;
  } catch (error) {
    err(`loom session: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}
