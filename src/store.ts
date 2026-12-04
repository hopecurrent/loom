// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The fleet's memory: jobs, leases, and an append-only event log in SQLite.
 *
 * `Jobs` is the need; `Store` is one adapter that supplies it. The core does
 * not see SQL: selection is `pick` against a snapshot, and taking custody is
 * one `BEGIN IMMEDIATE … COMMIT` in this file.
 *
 * One writer owns the store. A second connection that races a claim waits for
 * the write lock and then finds the job already gone; it cannot grant it too.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_LIMITS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_TTL_MS,
  holdsCustody,
  isTerminal,
  nextFence,
  parseState,
  pick,
} from "./core/index.ts";
import type { Job, JobCandidate, Lease, Limits, State } from "./core/index.ts";

/** Where the store lives, relative to the directory loom runs in. */
export const DEFAULT_DB = "var/loom.db";

const SCHEMA = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

/**
 * Columns added to `jobs` after the table first shipped.
 *
 * `CREATE TABLE IF NOT EXISTS` leaves an existing table as it is, so a store
 * made before a column was added would never get it. Each entry here is added
 * to `jobs` with `ALTER TABLE ... ADD COLUMN` when the store opens, when the
 * table lacks it and the column admits null or has a default; opening a store
 * a second time changes nothing. A later issue that adds a column to `jobs`
 * adds it here, and to `test/store-upgrade.test.ts`.
 */
export const ADDED_JOB_COLUMNS = [
  // 0062: the commit the task file is read from; null reads it where it is.
  { name: "input_commit", declaration: "input_commit TEXT" },
  // 0063: the model the job runs on; null runs LOOM_MODEL.
  { name: "model", declaration: "model TEXT" },
  // 0064: the branch and head a green result offers the gate; null until it does.
  { name: "candidate_branch", declaration: "candidate_branch TEXT" },
  { name: "candidate_head", declaration: "candidate_head TEXT" },
] as const;

/** How an attempt ended. Loom records the worker's report, not the verdict. */
export type Outcome = "succeeded" | "failed";

/**
 * What a green result offers the gate: the branch the run committed on and the
 * head that branch holds. The runner reads the head when the run ends, so the
 * gate tests the commit the run left and not whatever the tip holds later.
 */
export type { JobCandidate };

/**
 * What a cancel did.
 *
 * `cancelled` names the fence the job moved to and whether a lease was ended.
 * `terminal` is a job that was already finished; `unknown` is an id the store
 * has never seen. A refusal changes no row.
 */
export type CancelResult =
  | { kind: "cancelled"; jobId: string; state: State; fence: number; leaseEnded: boolean }
  | { kind: "terminal"; jobId: string; state: State }
  | { kind: "unknown"; jobId: string };

/**
 * What a caller supplies when enqueuing work.
 *
 * `createdAt` is supplied by the caller, not read from a clock here: the same
 * rule the core follows, so a test can enqueue at a fixed time.
 */
export interface JobInput {
  id: string;
  source: string;
  repo: string;
  base: string;
  task: string;
  /**
   * The commit the task file is read from. When it is set the task is a path
   * inside `repo`, and the runner reads the brief from that commit; when it is
   * absent the task is read where it stands.
   */
  inputCommit?: string | null;
  /**
   * The model the job runs on. The worker runs this model in place of
   * `LOOM_MODEL`, and a run whose usage names another model fails for
   * `configuration`; absent runs `LOOM_MODEL`.
   */
  model?: string | null;
  agent: string;
  priority?: number;
  maxAttempts?: number;
  createdAt: number;
}

/** One entry in the append-only log. `seq` is strictly increasing. */
export interface Event {
  seq: number;
  at: number;
  kind: string;
  jobId: string | null;
  detail: string | null;
}

/**
 * The durable, single-writer, transactional need from `design/needs.md`.
 *
 * The SQLite adapter is below; a Durable Object adapter can satisfy the same
 * interface without the core changing.
 */
export interface Jobs {
  enqueue(job: JobInput): Promise<Job>;
  claim(worker: string, ttlMs: number, now: number, limits?: Limits): Promise<Lease | null>;
  hold(id: string, fence: number, now: number, ttlMs?: number): Promise<boolean>;
  /**
   * Report the end of an attempt. A `succeeded` result names its candidate,
   * and the store refuses one that does not; a `failed` result names none.
   */
  finish(
    id: string,
    fence: number,
    outcome: Outcome,
    now: number,
    candidate?: JobCandidate | null,
  ): Promise<boolean>;
  cancel(id: string, reason: string | null, now: number): Promise<CancelResult>;
  reap(now: number): Promise<number>;
  lease(id: string): Promise<Lease | undefined>;
  leases(): Promise<Lease[]>;
  events(after: number): Promise<Event[]>;
  transaction<T>(fn: (tx: Jobs) => Promise<T>): Promise<T>;
}

export interface StoreOptions {
  /** How long a second connection waits for the write lock, in ms. */
  busyTimeoutMs?: number;
}

type Row = Record<string, unknown>;

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value) ?? "";
}

function blank(value: string): boolean {
  return typeof value !== "string" || value.trim() === "";
}

function whole(name: string, value: number, minimum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${name} must be a whole number at least ${minimum}, got ${value}`);
  }
  return value;
}

function required(name: string, value: string): string {
  if (blank(value)) throw new Error(`${name} is required`);
  return value;
}

function jobFromRow(row: Row): Job {
  const state = parseState(String(row.state)) ?? "failed";
  return {
    id: String(row.id),
    source: String(row.source),
    repo: String(row.repo),
    base: String(row.base),
    task: String(row.task),
    inputCommit: nullableText(row.input_commit),
    model: nullableText(row.model),
    agent: String(row.agent),
    priority: num(row.priority),
    attempts: num(row.attempts),
    maxAttempts: num(row.max_attempts),
    fence: num(row.fence),
    candidate: candidateFromRow(row),
    state,
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

/**
 * The candidate a row names, or `null` when it names none. Both halves are
 * written together, so a row that holds one and not the other names nothing.
 */
function candidateFromRow(row: Row): JobCandidate | null {
  const branch = nullableText(row.candidate_branch);
  const head = nullableText(row.candidate_head);
  if (branch === null || head === null) return null;
  if (blank(branch) || blank(head)) return null;
  return { branch, head };
}

function leaseFromRow(row: Row): Lease {
  return {
    jobId: String(row.job_id),
    worker: String(row.worker),
    fence: num(row.fence),
    until: num(row.until),
    repo: String(row.repo),
  };
}

function eventFromRow(row: Row): Event {
  return {
    seq: num(row.seq),
    at: num(row.at),
    kind: String(row.kind),
    jobId: nullableText(row.job_id),
    detail: nullableText(row.detail),
  };
}

/**
 * Add each column in `ADDED_JOB_COLUMNS` that the `jobs` table lacks. A table
 * from the schema already has all of them, so this does nothing on a new store
 * and nothing on a second open. One transaction, so a half-upgraded table does
 * not survive a failure.
 */
function addMissingJobColumns(db: DatabaseSync): void {
  const present = new Set(
    db.prepare("PRAGMA table_info(jobs)").all().map((row) => String((row as Row).name)),
  );
  const missing = ADDED_JOB_COLUMNS.filter((column) => !present.has(column.name));
  if (missing.length === 0) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const column of missing) {
      db.exec(`ALTER TABLE jobs ADD COLUMN ${column.declaration}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The original error is the one worth reporting.
    }
    throw error;
  }
}

/** The SQLite adapter behind `Jobs`. One connection, one writer per process. */
export class Store implements Jobs {
  private readonly db: DatabaseSync;
  private depth = 0;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_DB, options: StoreOptions = {}): Store {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    addMissingJobColumns(db);
    if (options.busyTimeoutMs !== undefined) {
      const wait = whole("busy timeout", options.busyTimeoutMs, 0);
      db.exec(`PRAGMA busy_timeout = ${wait}`);
    }
    return new Store(db);
  }

  close(): void {
    this.db.close();
  }

  /**
   * Run `fn` inside one immediate write transaction. A nested call joins the
   * open transaction, so composing `enqueue` and `claim` is still one commit.
   */
  private async inTransaction<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.depth > 0) return await fn();
    this.db.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    try {
      const result = await fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth reporting.
      }
      throw error;
    } finally {
      this.depth = 0;
    }
  }

  async transaction<T>(fn: (tx: Jobs) => Promise<T>): Promise<T> {
    return this.inTransaction(() => fn(this));
  }

  /**
   * Enqueue one job. Idempotent on the id: a retried request returns the
   * stored job and writes neither a second row nor a second event.
   */
  async enqueue(input: JobInput): Promise<Job> {
    const id = required("id", input.id);
    if (!/^[\x21-\x7e]{1,128}$/.test(id)) {
      throw new Error(`id must be 1 to 128 printable ASCII bytes with no whitespace, got "${id}"`);
    }
    const createdAt = whole("createdAt", input.createdAt, 0);
    const priority = whole("priority", input.priority ?? 0, Number.MIN_SAFE_INTEGER);
    const maxAttempts = whole(
      "maxAttempts",
      input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      1,
    );

    return this.inTransaction(() => {
      const inserted = this.db
        .prepare(
          `INSERT OR IGNORE INTO jobs
             (id, source, repo, base, task, input_commit, model, agent, priority,
              attempts, max_attempts, fence, state, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 'queued', ?, ?)`,
        )
        .run(
          id,
          required("source", input.source),
          required("repo", input.repo),
          required("base", input.base),
          required("task", input.task),
          input.inputCommit ?? null,
          input.model ?? null,
          required("agent", input.agent),
          priority,
          maxAttempts,
          createdAt,
          createdAt,
        );

      if (Number(inserted.changes) === 1) {
        this.appendEvent(createdAt, "job.queued", id, null);
      }

      const stored = this.jobSync(id);
      if (stored === undefined) throw new Error(`job ${id} was not stored`);
      return stored;
    });
  }

  /**
   * Take the next job for `worker`, or nothing if none is eligible.
   *
   * Selection reads a snapshot inside the same `BEGIN IMMEDIATE` that writes
   * the lease, so another connection cannot select the same job and commit
   * after this one: it waits for the lock, then sees the job is no longer
   * queued.
   */
  async claim(
    worker: string,
    ttlMs: number,
    now: number,
    limits: Limits = DEFAULT_LIMITS,
  ): Promise<Lease | null> {
    const holder = required("worker", worker);
    const ttl = whole("ttlMs", ttlMs, 0);
    const at = whole("now", now, 0);

    return this.inTransaction(() => {
      const chosen = pick(this.queuedSync(), this.leasesSync(), limits, at);
      if (chosen === undefined) return null;

      // The row is still the one the snapshot chose. The guard makes the
      // write conditional, so a moved row loses instead of being overwritten.
      const job = this.jobSync(chosen.id);
      if (
        job === undefined ||
        job.state !== "queued" ||
        job.attempts >= job.maxAttempts
      ) {
        return null;
      }

      const fence = nextFence(job.fence);
      const until = at + ttl;
      const changed = this.db
        .prepare(
          `UPDATE jobs
              SET state = 'leased', fence = ?, attempts = attempts + 1, updated_at = ?
            WHERE id = ? AND state = 'queued' AND fence = ? AND attempts = ?`,
        )
        .run(fence, at, job.id, job.fence, job.attempts);
      if (Number(changed.changes) !== 1) return null;

      this.db
        .prepare(
          `INSERT INTO leases (job_id, worker, fence, until, repo)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(job.id, holder, fence, until, job.repo);
      this.appendEvent(at, "job.leased", job.id, holder);

      return {
        jobId: job.id,
        worker: holder,
        fence,
        until,
        repo: job.repo,
      } satisfies Lease;
    });
  }

  /**
   * Extend a live claim. The fence and the deadline are both checked: a stale
   * worker is refused, and `now === until` is already too late.
   */
  async hold(
    id: string,
    fence: number,
    now: number,
    ttlMs: number = DEFAULT_TTL_MS,
  ): Promise<boolean> {
    const jobId = required("id", id);
    const presented = whole("fence", fence, 0);
    const at = whole("now", now, 0);
    const ttl = whole("ttlMs", ttlMs, 0);

    return this.inTransaction(() => {
      const changed = this.db
        .prepare(
          `UPDATE leases SET until = ?
            WHERE job_id = ? AND fence = ? AND until > ?`,
        )
        .run(at + ttl, jobId, presented, at);
      return Number(changed.changes) === 1;
    });
  }

  /**
   * Report the end of an attempt. Only the current fence on a job still in
   * custody may write; a stale report changes no row and appends no event.
   *
   * A green result names the branch and head it offers the gate, and a green
   * result without both is refused inside this transaction: nothing is written
   * and no event is appended, because a run that cannot say what it produced
   * gives the gate nothing to test. A red result names no candidate, and one it
   * carries is not recorded.
   */
  async finish(
    id: string,
    fence: number,
    outcome: Outcome,
    now: number,
    candidate: JobCandidate | null = null,
  ): Promise<boolean> {
    if (outcome !== "succeeded" && outcome !== "failed") return false;
    const jobId = required("id", id);
    const presented = whole("fence", fence, 0);
    const at = whole("now", now, 0);

    const branch = outcome === "succeeded" ? (candidate?.branch ?? "") : "";
    const head = outcome === "succeeded" ? (candidate?.head ?? "") : "";
    const namesNothing = outcome === "succeeded" && (blank(branch) || blank(head));

    return this.inTransaction(() => {
      // Custody first: a worker whose fence went stale is told that, not what
      // its result was missing. A live fence may not report a green result that
      // names no candidate, and the refusal writes nothing.
      if (namesNothing) {
        const job = this.jobSync(jobId);
        if (job === undefined || job.fence !== presented || !holdsCustody(job.state)) {
          return false;
        }
        throw new Error(
          `a succeeded result names its candidate: ${jobId} names no branch and head`,
        );
      }

      const changed = this.db
        .prepare(
          `UPDATE jobs
              SET state = ?, updated_at = ?, candidate_branch = ?, candidate_head = ?
            WHERE id = ? AND fence = ? AND state IN ('leased', 'running')`,
        )
        .run(outcome, at, branch === "" ? null : branch, head === "" ? null : head, jobId, presented);
      if (Number(changed.changes) !== 1) return false;

      this.db.prepare("DELETE FROM leases WHERE job_id = ?").run(jobId);
      this.appendEvent(at, "job.finished", jobId, outcome);
      return true;
    });
  }

  /**
   * Take a job away from whoever holds it. In one transaction the state becomes
   * `cancelled`, the fence advances (so the holder's next write is refused),
   * the lease is removed and one `cancelled` event records the reason.
   *
   * A job that is already terminal is refused and changes no row.
   */
  async cancel(id: string, reason: string | null, now: number): Promise<CancelResult> {
    const jobId = required("id", id);
    const at = whole("now", now, 0);

    return this.inTransaction(() => {
      const job = this.jobSync(jobId);
      if (job === undefined) return { kind: "unknown", jobId };
      if (isTerminal(job.state)) return { kind: "terminal", jobId, state: job.state };

      const fence = nextFence(job.fence);
      const changed = this.db
        .prepare(
          `UPDATE jobs SET state = 'cancelled', fence = ?, updated_at = ?
            WHERE id = ? AND fence = ? AND state = ?`,
        )
        .run(fence, at, jobId, job.fence, job.state);
      if (Number(changed.changes) !== 1) {
        // The guard lost: the row moved between the read and the write.
        const moved = this.jobSync(jobId);
        return moved === undefined
          ? { kind: "unknown", jobId }
          : { kind: "terminal", jobId, state: moved.state };
      }

      const leaseEnded = this.leaseSync(jobId) !== undefined;
      this.db.prepare("DELETE FROM leases WHERE job_id = ?").run(jobId);
      this.appendEvent(at, "cancelled", jobId, reason ?? null);
      return { kind: "cancelled", jobId, state: "cancelled", fence, leaseEnded };
    });
  }

  /**
   * Take back every expired lease. Selection of expired leases, the advanced
   * fence, the lease deletion and the event all happen in one transaction.
   */
  async reap(now: number): Promise<number> {
    const at = whole("now", now, 0);

    return this.inTransaction(() => {
      const expired = this.db
        .prepare(
          `SELECT l.job_id
             FROM leases l JOIN jobs j ON j.id = l.job_id
            WHERE l.until <= ? AND j.state IN ('leased', 'running')
            ORDER BY l.job_id ASC`,
        )
        .all(at)
        .map((row) => String((row as Row).job_id));

      let taken = 0;
      for (const jobId of expired) {
        const job = this.jobSync(jobId);
        if (job === undefined || !holdsCustody(job.state)) continue;

        const nextState: State = job.attempts >= job.maxAttempts ? "lost" : "queued";
        const fence = nextFence(job.fence);

        this.db.prepare("DELETE FROM leases WHERE job_id = ?").run(job.id);
        this.db
          .prepare(
            "UPDATE jobs SET state = ?, fence = ?, updated_at = ? WHERE id = ?",
          )
          .run(nextState, fence, at, job.id);
        this.appendEvent(at, "lease.lost", job.id, nextState);
        taken += 1;
      }
      return taken;
    });
  }

  async lease(id: string): Promise<Lease | undefined> {
    return this.leaseSync(required("id", id));
  }

  async events(after: number): Promise<Event[]> {
    const cursor = whole("after", after, 0);
    return this.db
      .prepare(
        "SELECT seq, at, kind, job_id, detail FROM events WHERE seq > ? ORDER BY seq ASC",
      )
      .all(cursor)
      .map((row) => eventFromRow(row as Row));
  }

  /** One job by id. A caller reads through the store, never the database. */
  async job(id: string): Promise<Job | undefined> {
    return this.jobSync(required("id", id));
  }

  /** Every job, oldest first. */
  async jobs(): Promise<Job[]> {
    return this.db
      .prepare(
        `SELECT id, source, repo, base, task, input_commit, model, agent, priority,
                attempts, max_attempts, fence, candidate_branch, candidate_head,
                state, created_at, updated_at
           FROM jobs ORDER BY created_at ASC, id ASC`,
      )
      .all()
      .map((row) => jobFromRow(row as Row));
  }

  /** Every lease currently held. */
  async leases(): Promise<Lease[]> {
    return this.leasesSync();
  }

  private jobSync(id: string): Job | undefined {
    const row = this.db
      .prepare(
        `SELECT id, source, repo, base, task, input_commit, model, agent, priority,
                attempts, max_attempts, fence, candidate_branch, candidate_head,
                state, created_at, updated_at
           FROM jobs WHERE id = ?`,
      )
      .get(id);
    return row === undefined ? undefined : jobFromRow(row);
  }

  private queuedSync(): Job[] {
    return this.db
      .prepare(
        `SELECT id, source, repo, base, task, input_commit, model, agent, priority,
                attempts, max_attempts, fence, candidate_branch, candidate_head,
                state, created_at, updated_at
           FROM jobs WHERE state = 'queued'`,
      )
      .all()
      .map((row) => jobFromRow(row as Row));
  }

  private leasesSync(): Lease[] {
    return this.db
      .prepare("SELECT job_id, worker, fence, until, repo FROM leases ORDER BY job_id ASC")
      .all()
      .map((row) => leaseFromRow(row as Row));
  }

  private leaseSync(id: string): Lease | undefined {
    const row = this.db
      .prepare("SELECT job_id, worker, fence, until, repo FROM leases WHERE job_id = ?")
      .get(id);
    return row === undefined ? undefined : leaseFromRow(row);
  }

  private appendEvent(
    at: number,
    kind: string,
    jobId: string | null,
    detail: string | null,
  ): void {
    this.db
      .prepare("INSERT INTO events (at, kind, job_id, detail) VALUES (?, ?, ?, ?)")
      .run(at, kind, jobId, detail);
  }
}
