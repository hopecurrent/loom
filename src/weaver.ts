// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The weaver: N issues, a concurrency, a deadline, and one sentence at the end.
 *
 * A weaver enqueues one job per issue and monitors them. Workers execute
 * independently via claim/hold/done/fail; the weaver watches job states,
 * lands green branches, and writes the sentence when the work is done or
 * the deadline passes.
 *
 * The sentence is generated from state (the weaver record, the jobs in the
 * store, the rows in the ledger) by `sentence()`. No model composes it, and the
 * weaver decides nothing: a run that came back clean but was not landed is
 * "needs a decision", not "landed".
 *
 * The weaver lives in `var/weaver.db`, a file of its own, like the lander's.
 * Nothing here reads a clock: every function that needs the time is handed
 * `now`; only the command line passes `Date.now`.
 */

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, globSync, mkdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Job } from "./core/index.ts";
import { candidateFor } from "./forge.ts";
import type { Forge, LandOutcome } from "./forge.ts";
import { checkIssueFile } from "./issue.ts";
import type { LandResult } from "./land.ts";
import { DEFAULT_DB as LEDGER_DB, Ledger } from "./ledger.ts";
import { describeFix, healLand, resolveRepo } from "./runner.ts";
import { tickCommand } from "./tick.ts";
import { DEFAULT_DB as STORE_DB, Store } from "./store.ts";

/** Where the weaver record lives, relative to the directory loom runs in. */
export const DEFAULT_WEAVER_DB = "var/weaver.db";

/** Where a closed weaver's sentence is appended, one file per weaver. */
export const DEFAULT_WEAVERS_DIR = "var/weavers";

/** Where a task file is looked for when an issue is named by its id. */
export const ISSUES_DIR = "plan/issues";

/** A refusal a person can act on. The command exits non-zero. */
export class WeaverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WeaverError";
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
      throw new WeaverError(`concurrency must be a whole number at least 1, got ${limit}`);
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
    if (this.held === 0) throw new WeaverError("released a slot that was not held");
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
    throw new WeaverError(`a duration is a whole number and a unit (ms, s, m, h, d), got "${text}"`);
  }
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]] ?? 1;
  const ms = Number(match[1]) * unit;
  if (!Number.isSafeInteger(ms) || ms < 1) {
    throw new WeaverError(`a duration must be at least 1 ms and in range, got "${text}"`);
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

/** What the weaver recorded about one issue. */
export interface IssueRecord {
  issue: string;
  jobId: string;
  path: string;
  outcome: Outcome | null;
  detail: string | null;
  startedAt: number | null;
  endedAt: number | null;
}

export interface WeaverRecord {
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
export function oneLine(text: string, max = 160): string {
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
        ? { issue, kind: "decision", detail: "still running when the weaver closed" }
        : { issue, kind: "pending", detail: "running" };
  }
}

export interface SentenceInput {
  weaver: Pick<WeaverRecord, "id" | "concurrency" | "startedAt" | "deadlineAt">;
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
  const { weaver, verdicts, at, closed } = input;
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
  const elapsed = formatDuration(at - weaver.startedAt);
  if (closed) {
    return `Weaver ${weaver.id} closed after ${elapsed}: ${count}, ${parts.join("; ")}. ${cost}`;
  }

  const left = eta(pending.length, weaver.concurrency, input.meanRunMs);
  let when = "ETA unknown";
  if (left !== null) {
    when = `ETA ${formatDuration(left)}`;
    if (weaver.deadlineAt !== null && at + left >= weaver.deadlineAt) when += ", past the deadline";
  }
  const deadline =
    weaver.deadlineAt === null
      ? ""
      : `, deadline in ${formatDuration(Math.max(0, weaver.deadlineAt - at))}`;
  return `Weaver ${weaver.id} is open after ${elapsed}: ${count}, ${parts.join("; ")}. ${when}${deadline}. ${cost}`;
}

/* ------------------------------------------------------------------ *
 * The record.
 * ------------------------------------------------------------------ */

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

-- One row per weaver. 'closed' is written once, by the UPDATE that finds it open.
CREATE TABLE IF NOT EXISTS weavers (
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

-- One row per issue in a weaver. The outcome is what the weaver saw happen.
CREATE TABLE IF NOT EXISTS weaver_issues (
  weaver_id TEXT    NOT NULL REFERENCES weavers (id),
  issue      TEXT    NOT NULL,
  job_id     TEXT    NOT NULL,
  path       TEXT    NOT NULL,
  outcome    TEXT    CHECK (outcome IN ('landed', 'failed', 'decision')),
  detail     TEXT,
  started_at INTEGER,
  ended_at   INTEGER,
  PRIMARY KEY (weaver_id, issue)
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

/** The weaver record, open. One writer per process. */
export class WeaverDb {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_WEAVER_DB): WeaverDb {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    return new WeaverDb(db);
  }

  close(): void {
    this.db.close();
  }

  /** Write a weaver and its issues together, or refuse if the id is taken. */
  create(
    rec: Omit<WeaverRecord, "state" | "closedAt" | "sentence" | "notifyError">,
    issues: readonly Pick<IssueRecord, "issue" | "jobId" | "path">[],
  ): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.get(rec.id) !== undefined) {
        throw new WeaverError(`weaver ${rec.id} already exists`);
      }
      this.db
        .prepare(
          `INSERT INTO weavers (id, state, repo, base, concurrency, started_at, deadline_at)
           VALUES (?, 'open', ?, ?, ?, ?, ?)`,
        )
        .run(
          rec.id,
          rec.repo,
          rec.base,
          rec.concurrency,
          rec.startedAt,
          rec.deadlineAt,
        );
      const insert = this.db.prepare(
        "INSERT INTO weaver_issues (weaver_id, issue, job_id, path) VALUES (?, ?, ?, ?)",
      );
      for (const issue of issues) insert.run(rec.id, issue.issue, issue.jobId, issue.path);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Take back a weaver whose jobs could not be enqueued. Only an open one, only unstarted. */
  discard(id: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM weaver_issues WHERE weaver_id = ?").run(id);
      this.db.prepare("DELETE FROM weavers WHERE id = ? AND state = 'open'").run(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  get(id: string): WeaverRecord | undefined {
    const row = this.db.prepare("SELECT * FROM weavers WHERE id = ?").get(id);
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
      .prepare("SELECT * FROM weaver_issues WHERE weaver_id = ? ORDER BY rowid ASC")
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
      .prepare("UPDATE weaver_issues SET started_at = ? WHERE weaver_id = ? AND issue = ?")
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
        `UPDATE weaver_issues
            SET outcome = ?, detail = ?, started_at = ?, ended_at = ?
          WHERE weaver_id = ? AND issue = ? AND outcome IS NULL`,
      )
      .run(outcome, detail, startedAt, endedAt, id, issue);
  }

  /**
   * Close the weaver. True for the one caller whose update found it open; every
   * other caller gets false and must do nothing more. This is the whole of
   * "a weaver closes exactly once".
   */
  closeOnce(id: string, at: number, text: string): boolean {
    const changed = this.db
      .prepare(
        "UPDATE weavers SET state = 'closed', closed_at = ?, sentence = ? WHERE id = ? AND state = 'open'",
      )
      .run(at, text, id);
    return Number(changed.changes) === 1;
  }

  setNotifyError(id: string, message: string): void {
    this.db.prepare("UPDATE weavers SET notify_error = ? WHERE id = ?").run(message, id);
  }
}

/* ------------------------------------------------------------------ *
 * Reading the state into a sentence.
 * ------------------------------------------------------------------ */

/** What a weaver needs from the store. `Store` supplies it. */
export interface WeaverJobs {
  job(id: string): Promise<Job | undefined>;
}

/** The sentence for a weaver as it stands, from the record, the store and the ledger. */
export async function readSentence(
  db: WeaverDb,
  jobs: WeaverJobs,
  ledger: Ledger,
  id: string,
  at: number,
  closing: boolean,
): Promise<{ text: string; verdicts: Verdict[] }> {
  const weaver = db.get(id);
  if (weaver === undefined) throw new WeaverError(`no weaver "${id}"`);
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

  const closed = weaver.state === "closed";
  const text = sentence({
    weaver,
    verdicts,
    microUsd,
    at: closed ? (weaver.closedAt ?? at) : at,
    closed: closing || closed,
    meanRunMs,
  });
  return { text, verdicts };
}

/* ------------------------------------------------------------------ *
 * Starting, running, closing.
 * ------------------------------------------------------------------ */

export interface WeaverDeps {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** How long to wait between polls of the store. A test passes a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** The poll interval in ms; the deployment uses the default. */
  pollMs?: number;
  /**
   * Takes a branch that ran clean to `main`. Called one at a time. Without one,
   * a clean run is recorded as needing a decision: the weaver does not land by
   * itself.
   */
  forge?: Forge;
}

/** The sentence detail for a refusal: its reason, and the check that failed when one did. */
function landDetail(verdict: LandOutcome): string {
  const refused = verdict.result !== undefined && !verdict.result.landed ? verdict.result : undefined;
  const reason = verdict.reason ?? refused?.reason ?? "refused";
  const check = refused?.failedCheck;
  return check === undefined ? `not landed: ${reason}` : `not landed: ${reason}: ${check}`;
}

export interface StartOptions {
  /** Issue ids or task file paths, in the order given. */
  issues: readonly string[];
  concurrency: number;
  /** How long the weaver may start work, in ms from its start. */
  deadlineMs?: number;
  /** The repository the jobs run in: a path, or a name the runner resolves. */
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
  if (names.length === 0) problems.push("a weaver needs at least one issue");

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

/** A weaver id from the time it starts: `s20261129-101500`. */
export function weaverIdAt(at: number): string {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");
  return `s${stamp}`;
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface Closed {
  /** False when the weaver was already closed and this call did nothing. */
  closed: boolean;
  sentence: string;
  /** True when every issue landed. */
  clean: boolean;
}

/**
 * Close a weaver: write the sentence once, append it to
 * `var/weavers/<id>.md`, and hand it to `NOTIFY_CMD` if one is set. A second
 * call finds the weaver closed and does none of it.
 */
export async function closeWeaver(
  id: string,
  deps: {
    db: WeaverDb;
    jobs: WeaverJobs;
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

  const dir = resolve(deps.cwd, DEFAULT_WEAVERS_DIR);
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
      deps.err?.(`loom weaver: ${message}`);
    }
  }
  return { closed: true, sentence: text, clean };
}

/**
 * Validate, enqueue, run, close. Nothing is written until every issue has
 * been found and has passed the issue gate: a weaver with a missing issue
 * refuses to start.
 */
export async function startWeaver(options: StartOptions, deps: WeaverDeps = {}): Promise<Closed> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const out = deps.out ?? (() => undefined);
  const err = deps.err ?? (() => undefined);


  const { resolved, problems } = resolveIssues(options.issues, cwd);
  const repo = options.repo ?? cwd;
  try {
    resolveRepo(repo, cwd);
  } catch (error) {
    problems.push((error as Error).message);
  }
  const startedAt = now();
  const id = options.id ?? weaverIdAt(startedAt);
  if (!SAFE_ID.test(id) || id.includes("..")) {
    problems.push(`weaver id "${id}" is not usable: letters, digits, dot, dash and underscore only`);
  }
  if (problems.length > 0) {
    throw new WeaverError(`refusing to start:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  }

  const base = options.base ?? "main";
  const deadlineAt = options.deadlineMs === undefined ? null : startedAt + options.deadlineMs;
  const issues = resolved.map((r) => ({ ...r, jobId: `${id}-${r.issue}` }));

  const db = WeaverDb.open(join(cwd, DEFAULT_WEAVER_DB));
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
            source: `weaver:${id}`,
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
      `weaver ${id}: ${issues.length} issue${issues.length === 1 ? "" : "s"}, ` +
        `concurrency ${options.concurrency}` +
        (deadlineAt === null ? "" : `, deadline ${new Date(deadlineAt).toISOString()}`),
    );

    const pastDeadline = (): boolean => deadlineAt !== null && now() >= deadlineAt;
    const POLL_MS = deps.pollMs ?? 5000;
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

    // Workers execute independently via claim/hold/done/fail.
    // The weaver monitors job states, lands green branches, and writes the sentence.
    const landed = new Set<string>();
    const settled = new Set<string>();
    const issueStarted = new Map<string, number>();

    while (settled.size < issues.length && !pastDeadline()) {
      for (const issue of issues) {
        if (settled.has(issue.issue)) continue;
        const job = await store.job(issue.jobId);
        if (job === undefined) continue;

        const markStarted = (): void => {
          if (!issueStarted.has(issue.issue)) {
            const at = now();
            db.markStarted(id, issue.issue, at);
            issueStarted.set(issue.issue, at);
          }
        };

        if (job.state === "succeeded" && !landed.has(issue.issue)) {
          markStarted();
          if (deps.forge !== undefined) {
            const candidate = candidateFor(job, cwd);
            try {
              await deps.forge.submit(candidate);
              const verdict = await deps.forge.land(candidate);
              if (verdict.landed) {
                landed.add(issue.issue);
                settled.add(issue.issue);
                db.settle(id, issue.issue, "landed", "", now(), now());
                out(`landed ${issue.issue}`);
              } else {
                settled.add(issue.issue);
                const detail = landDetail(verdict);
                db.settle(id, issue.issue, "decision", oneLine(detail), now(), now());
                out(`decision ${issue.issue}: ${detail}`);
                // Attempt fix loop for a refused land.
                const refused: LandResult = {
                  landed: false,
                  branch: `job/${job.id}`,
                  reason: verdict.reason as Extract<LandResult, { landed: false }>["reason"] ?? "checks-failed",
                  detail: detail,
                };
                try {
                  const fix = await healLand(refused, job, resolveRepo(repo, cwd), { cwd, env, jobs: store, now });
                  if (fix !== undefined) out(describeFix(job, fix));
                } catch (error) {
                  err(`loom weaver: fix: ${error instanceof Error ? error.message : String(error)}`);
                }
              }
            } catch (error) {
              settled.add(issue.issue);
              const detail = `not landed: ${error instanceof Error ? error.message : String(error)}`;
              db.settle(id, issue.issue, "decision", oneLine(detail), now(), now());
              out(`decision ${issue.issue}: ${detail}`);
            }
          } else {
            settled.add(issue.issue);
            db.settle(id, issue.issue, "decision", "ran clean; not landed (no forge)", now(), now());
          }
        } else if (job.state === "failed" && !settled.has(issue.issue)) {
          markStarted();
          settled.add(issue.issue);
          const detail = `state: ${job.state}`;
          db.settle(id, issue.issue, "failed", detail, now(), now());
          out(`failed ${issue.issue}`);
        } else if ((job.state === "lost" || job.state === "cancelled") && !settled.has(issue.issue)) {
          markStarted();
          settled.add(issue.issue);
          db.settle(id, issue.issue, "decision", `state: ${job.state}`, now(), now());
          out(`decision ${issue.issue}: ${job.state}`);
        }
      }
      if (settled.size < issues.length && !pastDeadline()) {
        await sleep(POLL_MS);
      }
    }

    // Any issue not settled by now is still pending; leave it for a later close.
    const closed = await closeWeaver(id, { db, jobs: store, ledger, cwd, env, now: now(), err });
    return closed;
  } finally {
    ledger.close();
    store.close();
    db.close();
  }
}

/** The sentence for `weaver show`: frozen once closed, from state while open. */
export async function showWeaver(id: string, deps: WeaverDeps = {}): Promise<string> {
  const cwd = deps.cwd ?? process.cwd();
  const now = deps.now ?? Date.now;
  // Reading must not create a record: no file means no such weaver.
  if (!existsSync(join(cwd, DEFAULT_WEAVER_DB))) throw new WeaverError(`no weaver "${id}"`);
  const db = WeaverDb.open(join(cwd, DEFAULT_WEAVER_DB));
  const store = Store.open(join(cwd, STORE_DB));
  const ledger = Ledger.open(join(cwd, LEDGER_DB));
  try {
    const weaver = db.get(id);
    if (weaver === undefined) throw new WeaverError(`no weaver "${id}"`);
    if (weaver.state === "closed" && weaver.sentence !== null) return weaver.sentence;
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

export const WEAVER_USAGE = `usage: loom weaver start --issues=a,b,c [--concurrency=N] [--deadline=4h] [--repo=PATH] [--base=main] [--id=ID] [--project=NAME]
       loom weaver show ID
       loom weaver tick --repo=NAME [--base=main]`;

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
    if (!VALUE_FLAGS.has(name)) throw new WeaverError(`unknown flag --${name}`);
    let value: string | undefined;
    if (eq !== -1) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) {
      throw new WeaverError(`--${name} needs a value`);
    }
    flags.set(name, value);
  }
  return { positional, flags };
}

/**
 * `loom weaver start|show|tick`. Exit 0 when every issue landed, 1 when not, 2
 * on a refusal. `tick` is one pass of a timer (`src/tick.ts`), and it exits 0
 * whether it ran or found the lock held.
 */
export async function weaverCommand(argv: readonly string[], deps: WeaverDeps = {}): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const [verb, ...rest] = argv;
  // `tick` is one pass of a timer, not a batch: it reads its own two flags and
  // takes its own lock (`src/tick.ts`).
  if (verb === "tick") return tickCommand(rest, deps);
  try {
    const { positional, flags } = parseFlags(rest);
    if (verb === "show") {
      const id = positional[0];
      if (id === undefined || positional.length > 1) throw new WeaverError(WEAVER_USAGE);
      out(await showWeaver(id, deps));
      return 0;
    }
    if (verb !== "start" || positional.length > 0) throw new WeaverError(WEAVER_USAGE);

    const issues = (flags.get("issues") ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "");
    const concurrencyText = flags.get("concurrency") ?? "1";
    if (!/^\d+$/.test(concurrencyText)) {
      throw new WeaverError(`--concurrency must be a whole number, got "${concurrencyText}"`);
    }
    const deadline = flags.get("deadline");
    const result = await startWeaver(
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
    err(`loom weaver: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}
