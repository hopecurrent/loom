// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The thread record: one table in the weaver's store, one row per target and
 * issue, and an append-only log beside it.
 *
 * Every write goes through a transition from `src/core/thread.ts`, inside one
 * `BEGIN IMMEDIATE … COMMIT`, and appends exactly one `thread_events` row. A
 * transition that refuses changes no row and appends no event; a write that
 * throws takes its event with it. Nothing here updates or deletes an event.
 *
 * The clock is an argument: the caller passes `now`, as the core does.
 */

import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  charge,
  fail,
  land,
  makeReady,
  markLanded,
  open,
  park,
  parseThreadState,
  release,
  retry,
  start,
  succeed,
} from "./core/index.ts";
import type {
  Thread,
  ThreadCandidate,
  ThreadInput,
  ThreadRefusalName,
  ThreadResult,
  ThreadState,
} from "./core/index.ts";
import { DEFAULT_WEAVER_DB, formatUsd } from "./weaver.ts";

/**
 * The store `ThreadDb` opens by default: the weaver's, because the tick that
 * reads the threads reads the weaver's store too.
 */
export const DEFAULT_THREAD_DB = DEFAULT_WEAVER_DB;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

-- One row per target and issue: the pair is the key, so a second thread for
-- the same issue on the same target is a schema fact, not a rule to remember.
CREATE TABLE IF NOT EXISTS threads (
  target           TEXT    NOT NULL,
  issue            TEXT    NOT NULL,
  input_commit     TEXT    NOT NULL,
  model            TEXT    NOT NULL,
  budget_micro_usd INTEGER NOT NULL CHECK (budget_micro_usd >= 0),
  budget_attempts  INTEGER NOT NULL CHECK (budget_attempts >= 1),
  state            TEXT    NOT NULL
        CHECK (state IN ('waiting', 'ready', 'running', 'candidate', 'landed', 'parked')),
  attempts         TEXT    NOT NULL DEFAULT '[]',  -- the job ids, in order, as JSON
  spent_micro_usd  INTEGER NOT NULL DEFAULT 0 CHECK (spent_micro_usd >= 0),
  candidate_branch TEXT,
  candidate_head   TEXT,
  landed_commit    TEXT,
  reason           TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  PRIMARY KEY (target, issue)
);

CREATE INDEX IF NOT EXISTS threads_by_state ON threads (state, updated_at ASC);

-- One row per accepted transition. A row is never updated or deleted.
CREATE TABLE IF NOT EXISTS thread_events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,
  target      TEXT    NOT NULL,
  issue       TEXT    NOT NULL,
  transition  TEXT    NOT NULL,
  from_state  TEXT    NOT NULL,
  to_state    TEXT    NOT NULL,
  detail      TEXT
);

CREATE INDEX IF NOT EXISTS thread_events_by_thread ON thread_events (target, issue, seq);
`;

/** One row of the append-only thread log. `seq` is strictly increasing. */
export interface ThreadEvent {
  seq: number;
  at: number;
  target: string;
  issue: string;
  transition: string;
  fromState: ThreadState;
  toState: ThreadState;
  detail: string | null;
}

/** What `apply` answers: the moved thread, or the reason it did not move. */
export type ThreadWrite =
  | { ok: true; thread: Thread; event: ThreadEvent }
  | { ok: false; reason: ThreadRefusalName; message: string };

type Row = Record<string, unknown>;

/** The columns of `threads` this code reads, in the order it checks them. */
const THREAD_COLUMNS = [
  "target",
  "issue",
  "input_commit",
  "model",
  "budget_micro_usd",
  "budget_attempts",
  "state",
  "attempts",
  "spent_micro_usd",
  "candidate_branch",
  "candidate_head",
  "landed_commit",
  "reason",
  "created_at",
  "updated_at",
] as const;

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function nullableText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return null;
}

function threadFromRow(row: Row): Thread {
  const state = parseThreadState(String(row.state)) ?? "parked";
  const branch = nullableText(row.candidate_branch);
  const head = nullableText(row.candidate_head);
  let attempts: string[] = [];
  try {
    const stored = nullableText(row.attempts) ?? "[]";
    const parsed: unknown = JSON.parse(stored);
    if (Array.isArray(parsed)) attempts = parsed.map((id) => String(id));
  } catch {
    attempts = [];
  }
  return {
    target: String(row.target),
    issue: String(row.issue),
    inputCommit: String(row.input_commit),
    model: String(row.model),
    budgetMicroUsd: num(row.budget_micro_usd),
    budgetAttempts: num(row.budget_attempts),
    state,
    attempts,
    spentMicroUsd: num(row.spent_micro_usd),
    candidate: branch !== null && head !== null ? { branch, head } : null,
    landedCommit: nullableText(row.landed_commit),
    reason: nullableText(row.reason),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

function eventFromRow(row: Row): ThreadEvent {
  return {
    seq: num(row.seq),
    at: num(row.at),
    target: String(row.target),
    issue: String(row.issue),
    transition: String(row.transition),
    fromState: parseThreadState(String(row.from_state)) ?? "parked",
    toState: parseThreadState(String(row.to_state)) ?? "parked",
    detail: nullableText(row.detail),
  };
}

/**
 * A transition function from the core, applied to the stored thread. The
 * functions take the thread and return the next one or a refusal; `ThreadDb`
 * supplies the store and the clock and writes the result.
 */
type Step = (thread: Thread, now: number) => ThreadResult;

/** The weaver's thread record. One writer per process. */
export class ThreadDb {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_THREAD_DB): ThreadDb {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    return new ThreadDb(db);
  }

  /**
   * Open a store that already exists, for reading only. Nothing is created: no
   * folder, no file, and no table. A store whose `threads` table lacks a column
   * this code reads is refused, because the reads below it would fail obscurely.
   */
  static openReadOnly(path: string): ThreadDb {
    if (!existsSync(path)) throw new Error("no thread store at " + path);
    const db = new DatabaseSync(path, { readOnly: true });
    const columns = new Set(
      db
        .prepare("PRAGMA table_info(threads)")
        .all()
        .map((row) => String((row as Row).name)),
    );
    for (const name of THREAD_COLUMNS) {
      if (!columns.has(name)) {
        db.close();
        throw new Error("the thread store at " + path + " has no column " + name);
      }
    }
    return new ThreadDb(db);
  }

  close(): void {
    this.db.close();
  }

  /** One thread, by its target and issue. */
  get(target: string, issue: string): Thread | undefined {
    const row = this.db
      .prepare("SELECT * FROM threads WHERE target = ? AND issue = ?")
      .get(target, issue);
    return row === undefined ? undefined : threadFromRow(row);
  }

  /** Every thread, oldest first, or those of one target. */
  all(target?: string): Thread[] {
    const rows =
      target === undefined
        ? this.db
            .prepare("SELECT * FROM threads ORDER BY created_at ASC, target ASC, issue ASC")
            .all()
        : this.db
            .prepare(
              "SELECT * FROM threads WHERE target = ? ORDER BY created_at ASC, issue ASC",
            )
            .all(target);
    return rows.map((row) => threadFromRow(row as Row));
  }

  /** The log for one thread, oldest first. */
  events(target: string, issue: string): ThreadEvent[] {
    return this.db
      .prepare(
        `SELECT seq, at, target, issue, transition, from_state, to_state, detail
           FROM thread_events WHERE target = ? AND issue = ?
          ORDER BY seq ASC`,
      )
      .all(target, issue)
      .map((row) => eventFromRow(row as Row));
  }

  /**
   * Open a thread and write its first event. A second thread for the same
   * target and issue is refused; the first one stands.
   */
  create(input: ThreadInput): ThreadWrite {
    const at = input.createdAt;
    return this.inTransaction(() => {
      if (this.get(input.target, input.issue) !== undefined) {
        return {
          ok: false as const,
          reason: "invalid" as const,
          message: `a thread for ${input.issue} on ${input.target} already exists`,
        };
      }
      const opened = open(input);
      if (!opened.ok) return opened;
      this.write(opened.thread);
      const event = this.appendEvent(at, opened.thread, "open", null, null);
      return { ok: true as const, thread: opened.thread, event };
    });
  }

  /**
   * Write a thread that already has a history, as another store returned it,
   * and log the copy. A thread the store already holds is refused; that one
   * stands.
   */
  copyIn(thread: Thread, at: number, detail: string): ThreadWrite {
    return this.inTransaction(() => {
      if (this.get(thread.target, thread.issue) !== undefined) {
        return {
          ok: false as const,
          reason: "invalid" as const,
          message: `a thread for ${thread.issue} on ${thread.target} already exists`,
        };
      }
      this.write(thread);
      const event = this.appendEvent(at, thread, "copy-in", thread.state, detail);
      return { ok: true as const, thread, event };
    });
  }

  /** `waiting` → `ready`. */
  makeReady(target: string, issue: string, now: number): ThreadWrite {
    return this.apply(target, issue, now, "make-ready", (thread, at) => makeReady(thread, at));
  }

  /** `ready` → `running`: one job id joins the attempts, in order. */
  start(target: string, issue: string, now: number, jobId: string, model?: string): ThreadWrite {
    return this.apply(target, issue, now, "start", (thread, at) =>
      start(thread, at, jobId, model),
    );
  }

  /** `running` → `candidate`. */
  succeed(target: string, issue: string, now: number, candidate: ThreadCandidate): ThreadWrite {
    return this.apply(target, issue, now, "succeed", (thread, at) => succeed(thread, at, candidate));
  }

  /** `running` → `ready`, with what the attempt cost. */
  fail(
    target: string,
    issue: string,
    now: number,
    reason: string,
    spentMicroUsd = 0,
  ): ThreadWrite {
    return this.apply(target, issue, now, "fail", (thread, at) =>
      fail(thread, at, reason, spentMicroUsd),
    );
  }

  /** `candidate` → `ready`, carrying the gate's refusal. */
  retry(target: string, issue: string, now: number, reason: string): ThreadWrite {
    return this.apply(target, issue, now, "retry", (thread, at) => retry(thread, at, reason));
  }

  /** `candidate` → `landed`. Terminal. */
  land(target: string, issue: string, now: number, commit: string): ThreadWrite {
    return this.apply(target, issue, now, "land", (thread, at) => land(thread, at, commit));
  }

  /** → `parked`, with the reason a person reads. */
  park(target: string, issue: string, now: number, reason: string): ThreadWrite {
    return this.apply(target, issue, now, "park", (thread, at) => park(thread, at, reason));
  }

  /** `parked` → `ready`: a person's word, and the only way out of `parked`. */
  release(target: string, issue: string, now: number, reason?: string): ThreadWrite {
    return this.apply(target, issue, now, "release", (thread, at) =>
      release(thread, at, reason),
    );
  }

  /** → `landed` for a commit made outside the gate. */
  markLanded(target: string, issue: string, now: number, commit: string): ThreadWrite {
    return this.apply(target, issue, now, "mark-landed", (thread, at) =>
      markLanded(thread, at, commit),
    );
  }

  /** Add what an attempt cost, alone. */
  charge(target: string, issue: string, now: number, microUsd: number): ThreadWrite {
    return this.apply(target, issue, now, "charge", (thread, at) => charge(thread, at, microUsd));
  }

  /**
   * One transition, one transaction: the row and its event commit together or
   * not at all. A refusal writes nothing and rolls nothing back, because it
   * wrote nothing.
   */
  private apply(
    target: string,
    issue: string,
    now: number,
    transition: string,
    step: Step,
  ): ThreadWrite {
    return this.inTransaction(() => {
      const thread = this.get(target, issue);
      if (thread === undefined) {
        return {
          ok: false as const,
          reason: "invalid" as const,
          message: `no thread for ${issue} on ${target}`,
        };
      }
      const next = step(thread, now);
      if (!next.ok) return next;
      this.write(next.thread);
      const event = this.appendEvent(now, next.thread, transition, thread.state, null);
      return { ok: true as const, thread: next.thread, event };
    });
  }

  private write(thread: Thread): void {
    this.db
      .prepare(
        `INSERT INTO threads
           (target, issue, input_commit, model, budget_micro_usd, budget_attempts,
            state, attempts, spent_micro_usd, candidate_branch, candidate_head,
            landed_commit, reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (target, issue) DO UPDATE SET
           input_commit = excluded.input_commit,
           model = excluded.model,
           budget_micro_usd = excluded.budget_micro_usd,
           budget_attempts = excluded.budget_attempts,
           state = excluded.state,
           attempts = excluded.attempts,
           spent_micro_usd = excluded.spent_micro_usd,
           candidate_branch = excluded.candidate_branch,
           candidate_head = excluded.candidate_head,
           landed_commit = excluded.landed_commit,
           reason = excluded.reason,
           updated_at = excluded.updated_at`,
      )
      .run(
        thread.target,
        thread.issue,
        thread.inputCommit,
        thread.model,
        thread.budgetMicroUsd,
        thread.budgetAttempts,
        thread.state,
        JSON.stringify(thread.attempts),
        thread.spentMicroUsd,
        thread.candidate?.branch ?? null,
        thread.candidate?.head ?? null,
        thread.landedCommit,
        thread.reason,
        thread.createdAt,
        thread.updatedAt,
      );
  }

  private appendEvent(
    at: number,
    thread: Thread,
    transition: string,
    fromState: ThreadState | null,
    detail: string | null,
  ): ThreadEvent {
    this.db
      .prepare(
        `INSERT INTO thread_events (at, target, issue, transition, from_state, to_state, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(at, thread.target, thread.issue, transition, fromState ?? thread.state, thread.state, detail);
    const row = this.db
      .prepare(
        `SELECT seq, at, target, issue, transition, from_state, to_state, detail
           FROM thread_events WHERE seq = last_insert_rowid()`,
      )
      .get();
    return eventFromRow(row as Row);
  }

  private inTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth reporting.
      }
      throw error;
    }
  }
}

/**
 * One line per thread: issue, state, attempts, spend, and the landed commit or
 * the reason. `format` is handed in so the caller owns the money format.
 */
export function laneLine(thread: Thread, formatUsd: (microUsd: number) => string): string {
  const attempts = `${thread.attempts.length}/${thread.budgetAttempts} attempt${
    thread.budgetAttempts === 1 ? "" : "s"
  }`;
  const parts = [thread.issue, thread.state, attempts, formatUsd(thread.spentMicroUsd)];
  if (thread.state === "landed") {
    parts.push(`landed ${thread.landedCommit ?? ""}`.trim());
  } else if (thread.reason !== null) {
    parts.push(thread.reason.replace(/\s+/g, " ").trim());
  }
  return `${thread.target} ${parts.join("  ")}`;
}

/** The `lanes` verb's usage line. */
export const LANES_USAGE = `usage: loom lanes [--repo=NAME]

  one line per thread: issue, state, attempts, spend, and the landed commit
  or the reason. With no threads it prints nothing and exits 0.`;

/* ------------------------------------------------------------------ *
 * The verb.
 * ------------------------------------------------------------------ */

export interface LanesDeps {
  /** The thread record to read. */
  threads: Pick<ThreadDb, "all">;
  out: (line: string) => void;
}

/**
 * `loom lanes [--repo=NAME]`: one line per thread. It reads only, so a store
 * with no threads prints nothing and still exits 0.
 */
export function lanesCommand(argv: readonly string[], deps: LanesDeps): number {
  let target: string | undefined;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      deps.out(LANES_USAGE);
      return 0;
    }
    if (arg.startsWith("--repo=")) {
      target = arg.slice("--repo=".length);
    } else if (arg === "--repo") {
      deps.out("loom lanes: --repo needs a name, as --repo=NAME");
      return 2;
    } else {
      deps.out(LANES_USAGE);
      return 2;
    }
  }

  for (const thread of deps.threads.all(target)) {
    deps.out(laneLine(thread, formatUsd));
  }
  return 0;
}
