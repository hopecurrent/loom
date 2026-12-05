// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The ledger: one table for every dollar spent, written by the code that spends
 * it. The schema is this file; the money in it is integer micro-USD.
 *
 * Four tables and nothing else: `rates` (prices as data), `runs` (one row per
 * spend, written by the spender), `sessions` (a month read at the session
 * level), `reconciliations` (the provider invoice, typed in once a month). The
 * row is never rebuilt from a log: there is nothing to rebuild it from.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { estimate, CostError, writeIfChanged } from "./cost.ts";
import type { Measured, CpuBasis } from "./cost.ts";
import { PRICES, PRICES_SOURCE_DATE, PRICES_VERSION, resolveRate } from "./prices.ts";
import type { Rate, RateKind } from "./prices.ts";

/** Where the ledger lives, relative to the directory loom runs in. */
export const DEFAULT_DB = "var/loom.db";

/** Where a month's CSV is written, relative to the directory loom runs in. */
export const DEFAULT_COSTS_DIR = "var/costs";

export const SCHEMA_VERSION = 1;

/**
 * The schema, in one place. `usd_est_micro` is the estimate priced at write
 * time; `usd_actual_micro` is filled by the monthly reconciliation against the
 * invoice. Both are integer micro-USD.
 */
export const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA user_version = ${SCHEMA_VERSION};

-- Prices are data, not code: a price change is a row, effective from a day.
CREATE TABLE IF NOT EXISTS rates (
  effective_from      TEXT    NOT NULL,
  kind                TEXT    NOT NULL,
  model               TEXT    NOT NULL,           -- a model id, or '*' for compute
  unit                TEXT    NOT NULL,           -- vcpu_h | gib_h | gb_day | mtok
  micro_usd_per_unit  INTEGER NOT NULL CHECK (micro_usd_per_unit >= 0),
  prices_version      TEXT    NOT NULL,
  source_date         TEXT    NOT NULL,
  PRIMARY KEY (effective_from, kind, model)
);

-- One row per run, written by whoever spends the money.
CREATE TABLE IF NOT EXISTS runs (
  run_id              TEXT    PRIMARY KEY,
  session_id          TEXT,
  issue               INTEGER CHECK (issue IS NULL OR issue >= 0),
  repo                TEXT,
  project             TEXT    NOT NULL CHECK (length(project) BETWEEN 1 AND 64),
  kind                TEXT    NOT NULL CHECK (kind IN ('design', 'task', 'fix', 'check')),
  started_at          TEXT    NOT NULL,
  ended_at            TEXT,
  vcpu_milli          INTEGER NOT NULL DEFAULT 0 CHECK (vcpu_milli >= 0),
  mib                 INTEGER NOT NULL DEFAULT 0 CHECK (mib >= 0),
  disk_mb             INTEGER NOT NULL DEFAULT 0 CHECK (disk_mb >= 0),
  sandbox_ms          INTEGER NOT NULL DEFAULT 0 CHECK (sandbox_ms >= 0),
  cpu_ms              INTEGER CHECK (cpu_ms IS NULL OR cpu_ms >= 0),
  cpu_basis           TEXT    NOT NULL CHECK (cpu_basis IN ('reported', 'wall')),
  model               TEXT,
  tokens_in           INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out          INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  tokens_cached       INTEGER NOT NULL DEFAULT 0 CHECK (tokens_cached >= 0),
  tokens_cache_write  INTEGER NOT NULL DEFAULT 0 CHECK (tokens_cache_write >= 0),
  usd_est_micro       INTEGER NOT NULL CHECK (usd_est_micro >= 0),
  usd_actual_micro    INTEGER,
  invoice_month       TEXT,
  rates_version       TEXT    NOT NULL
);

-- One row per session, so a month can be read at the session level.
CREATE TABLE IF NOT EXISTS sessions (
  session_id      TEXT    PRIMARY KEY,
  started_at      TEXT    NOT NULL,
  ended_at        TEXT,
  issues          INTEGER NOT NULL CHECK (issues >= 0),
  usd_est_micro   INTEGER NOT NULL CHECK (usd_est_micro >= 0)
);

-- The provider invoice, typed in once a month.
CREATE TABLE IF NOT EXISTS reconciliations (
  month             TEXT    NOT NULL,
  provider          TEXT    NOT NULL,
  usd_actual_micro  INTEGER NOT NULL,
  note              TEXT,
  PRIMARY KEY (month, provider)
);

CREATE INDEX IF NOT EXISTS runs_by_month ON runs (substr(started_at, 1, 7));
CREATE INDEX IF NOT EXISTS runs_by_session ON runs (session_id);
`;

export type Project = string;
export type RunKind = "design" | "task" | "fix" | "check";

export interface RunInput {
  runId: string;
  project: Project;
  kind: RunKind;
  startedAt: string;
  endedAt: string | null;
  sessionId: string | null;
  issue: number | null;
  repo: string | null;
  measured: Measured;
}

export interface RunRecord extends RunInput {
  microUsd: number;
  cpuBasis: CpuBasis;
  ratesVersion: string;
}

export interface Bucket {
  /** project, kind, session id, or issue number; `unassigned` when there is none. */
  key: string;
  runs: number;
  microUsd: number;
}

export interface Reconciliation {
  provider: string;
  microUsd: number;
}

export interface Report {
  /** `YYYY-MM`, or null for the whole ledger. */
  month: string | null;
  runs: number;
  microUsd: number;
  reconciled: Reconciliation[];
  byProject: Bucket[];
  byKind: Bucket[];
  byWeaver: Bucket[];
  byIssue: Bucket[];
}

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function str(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value) ?? "";
}

/** The ledger, open. One writer: a second writer on the same file is a bug. */
export class Ledger {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_DB): Ledger {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    const ledger = new Ledger(db);
    ledger.seedRates();
    return ledger;
  }

  close(): void {
    this.db.close();
  }

  /** Seed the shipped rates. A rate already present is left alone: prices are data. */
  private seedRates(): void {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO rates
         (effective_from, kind, model, unit, micro_usd_per_unit, prices_version, source_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const rate of PRICES) {
      insert.run(
        rate.effectiveFrom,
        rate.kind,
        rate.model,
        rate.unit,
        rate.microUsdPerUnit,
        PRICES_VERSION,
        PRICES_SOURCE_DATE,
      );
    }
  }

  /**
   * The rates in force on `date` (`YYYY-MM-DD`), as a lookup. Compute kinds
   * ignore the model; model kinds need one, and a model with no rate stays
   * missing so `estimate` can refuse rather than guess.
   */
  rateLookup(date: string): (kind: RateKind, model: string | null) => Rate | undefined {
    const rows = this.db
      .prepare(
        `SELECT effective_from, kind, model, unit, micro_usd_per_unit
           FROM rates WHERE effective_from <= ? ORDER BY effective_from ASC`,
      )
      .all(date);
    const rates: Rate[] = rows.map((row) => ({
      effectiveFrom: String(row.effective_from),
      kind: String(row.kind) as RateKind,
      model: String(row.model),
      unit: String(row.unit) as Rate["unit"],
      microUsdPerUnit: num(row.micro_usd_per_unit),
    }));
    return (kind, model) => resolveRate(rates, kind, model, date);
  }

  /**
   * Which price file was in force on `date`: the row records it, so a month can
   * be read knowing what priced it.
   */
  ratesVersion(date: string): string {
    const row = this.db
      .prepare(
        `SELECT prices_version FROM rates WHERE effective_from <= ?
          ORDER BY effective_from DESC LIMIT 1`,
      )
      .get(date);
    return row === undefined ? PRICES_VERSION : String(row.prices_version);
  }

  /**
   * Price a run and write its row, in one transaction with the session it
   * belongs to. A run whose kind or model has no rate is refused here and leaves
   * nothing behind.
   */
  /**
   * Write one run. A quantity with no rate in force refuses the row, because a
   * price nobody published is a guess; `allowUnpriced` writes the row anyway,
   * priced at zero, with `rates_version` reading `unpriced`. The deployment sets
   * it while a deferral holds, and the report then says which rows no price
   * reached.
   */
  addRun(input: RunInput, options: { allowUnpriced?: boolean } = {}): RunRecord {
    if (input.endedAt !== null && Date.parse(input.endedAt) < Date.parse(input.startedAt)) {
      throw new CostError(`run ${input.runId} ends before it starts`);
    }
    const date = input.startedAt.slice(0, 10);
    const rates = this.rateLookup(date);
    const priced = estimate(input.measured, rates, { allowUnpriced: options.allowUnpriced });
    const ratesVersion = priced.unpriced.length > 0 ? "unpriced" : this.ratesVersion(date);

    const insert = this.db.prepare(
      `INSERT INTO runs
         (run_id, session_id, issue, repo, project, kind, started_at, ended_at,
          vcpu_milli, mib, disk_mb, sandbox_ms, cpu_ms, cpu_basis, model,
          tokens_in, tokens_out, tokens_cached, tokens_cache_write,
          usd_est_micro, usd_actual_micro, invoice_month, rates_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    );

    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.runExists(input.runId)) {
        throw new CostError(`run ${input.runId} is already in the ledger; a run is written once`);
      }
      const m = input.measured;
      insert.run(
        input.runId,
        input.sessionId,
        input.issue,
        input.repo,
        input.project,
        input.kind,
        input.startedAt,
        input.endedAt,
        m.vcpuMilli,
        m.mib,
        m.diskMb,
        m.sandboxMs,
        m.cpuMs,
        priced.cpuBasis,
        m.model,
        m.tokensIn,
        m.tokensOut,
        m.tokensCached,
        m.tokensCacheWrite,
        priced.microUsd,
        ratesVersion,
      );
      if (input.sessionId !== null) this.refreshSession(input.sessionId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    return { ...input, microUsd: priced.microUsd, cpuBasis: priced.cpuBasis, ratesVersion };
  }

  private runExists(runId: string): boolean {
    return this.db.prepare("SELECT 1 AS one FROM runs WHERE run_id = ?").get(runId) !== undefined;
  }

  /**
   * Recompute the session row from its runs: the session is an aggregate of the
   * ledger, never a second source of truth for it.
   */
  private refreshSession(sessionId: string): void {
    const row = this.db
      .prepare(
        `SELECT min(started_at) AS started_at, max(ended_at) AS ended_at,
                count(DISTINCT issue) AS issues, coalesce(sum(usd_est_micro), 0) AS micros,
                count(*) AS runs
           FROM runs WHERE session_id = ?`,
      )
      .get(sessionId);
    if (row === undefined) return;
    this.db
      .prepare(
        `INSERT INTO sessions (session_id, started_at, ended_at, issues, usd_est_micro)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           started_at = excluded.started_at,
           ended_at = excluded.ended_at,
           issues = excluded.issues,
           usd_est_micro = excluded.usd_est_micro`,
      )
      .run(
        sessionId,
        String(row.started_at),
        str(row.ended_at),
        num(row.issues),
        num(row.micros),
      );
  }

  /** The rows for a month (`YYYY-MM`), or the whole ledger when null. */
  runs(month: string | null = null): RunRecord[] {
    const where = month === null ? "" : "WHERE substr(started_at, 1, 7) = ?";
    const params = month === null ? [] : [month];
    const rows = this.db
      .prepare(`SELECT * FROM runs ${where} ORDER BY started_at ASC, run_id ASC`)
      .all(...params);
    return rows.map((row) => ({
      runId: String(row.run_id),
      project: String(row.project),
      kind: String(row.kind) as RunKind,
      startedAt: String(row.started_at),
      endedAt: str(row.ended_at),
      sessionId: str(row.session_id),
      issue: row.issue === null ? null : num(row.issue),
      repo: str(row.repo),
      measured: {
        sandboxMs: num(row.sandbox_ms),
        cpuMs: row.cpu_ms === null ? null : num(row.cpu_ms),
        vcpuMilli: num(row.vcpu_milli),
        mib: num(row.mib),
        diskMb: num(row.disk_mb),
        model: str(row.model),
        tokensIn: num(row.tokens_in),
        tokensOut: num(row.tokens_out),
        tokensCached: num(row.tokens_cached),
        tokensCacheWrite: num(row.tokens_cache_write),
      },
      microUsd: num(row.usd_est_micro),
      cpuBasis: String(row.cpu_basis) as CpuBasis,
      ratesVersion: String(row.rates_version),
    }));
  }

  /**
   * What every run of one job cost, in micro-USD: the sum of the rows whose
   * run id is the job's own or the job's with a fence (`<job id>#<fence>`, the
   * id the runner writes). A job no row names costs zero, so a caller reads a
   * job that never ran without asking first whether it did.
   */
  jobTotal(jobId: string): number {
    const row = this.db
      .prepare(
        `SELECT coalesce(sum(usd_est_micro), 0) AS micros
           FROM runs WHERE run_id = ? OR substr(run_id, 1, ?) = ?`,
      )
      .get(jobId, jobId.length + 1, `${jobId}#`);
    return num(row?.micros);
  }

  /**
   * What the ledger holds for one UTC day (`YYYY-MM-DD`), in micro-USD. The day
   * is `started_at`'s first ten characters, which are UTC by construction, so a
   * run belongs to the day it started on and to no other.
   */
  dayTotal(date: string): { date: string; runs: number; microUsd: number } {
    const row = this.db
      .prepare(
        `SELECT count(*) AS runs, coalesce(sum(usd_est_micro), 0) AS micros
           FROM runs WHERE substr(started_at, 1, 10) = ?`,
      )
      .get(date);
    return { date, runs: num(row?.runs), microUsd: num(row?.micros) };
  }

  /** Totals by project, kind, session and issue, plus what the invoice said. */
  report(month: string | null = null): Report {
    const where = month === null ? "" : "WHERE substr(started_at, 1, 7) = ?";
    const params: string[] = month === null ? [] : [month];

    const bucket = (expression: string): Bucket[] =>
      this.db
        .prepare(
          `SELECT ${expression} AS k, count(*) AS runs, coalesce(sum(usd_est_micro), 0) AS micros
             FROM runs ${where} GROUP BY k ORDER BY k ASC`,
        )
        .all(...params)
        .map((row) => ({
          key: str(row.k) ?? "unassigned",
          runs: num(row.runs),
          microUsd: num(row.micros),
        }));

    const total = this.db
      .prepare(`SELECT count(*) AS runs, coalesce(sum(usd_est_micro), 0) AS micros FROM runs ${where}`)
      .get(...params);

    const reconciled =
      month === null
        ? []
        : this.db
            .prepare(
              "SELECT provider, usd_actual_micro FROM reconciliations WHERE month = ? ORDER BY provider ASC",
            )
            .all(month)
            .map((row) => ({ provider: String(row.provider), microUsd: num(row.usd_actual_micro) }));

    return {
      month,
      runs: num(total?.runs),
      microUsd: num(total?.micros),
      reconciled,
      byProject: bucket("project"),
      byKind: bucket("kind"),
      byWeaver: bucket("coalesce(session_id, 'unassigned')"),
      byIssue: bucket("coalesce(cast(issue AS TEXT), 'unassigned')"),
    };
  }

  /**
   * Write the month's CSV: one header row, one row per run, oldest first. Same
   * month, same rows, same bytes — a repeated export rewrites nothing.
   */
  exportMonth(
    month: string,
    dir: string = DEFAULT_COSTS_DIR,
  ): { path: string; rows: number; bytes: number; changed: boolean } {
    const rows = this.runs(month);
    const text = csv(rows);
    const path = `${dir}/${month}.csv`;
    const written = writeIfChanged(path, text);
    return { path, rows: rows.length, bytes: written.bytes, changed: written.changed };
  }
}

const COLUMNS = [
  "run_id",
  "session_id",
  "issue",
  "repo",
  "project",
  "kind",
  "started_at",
  "ended_at",
  "cpu_basis",
  "vcpu_milli",
  "mib",
  "disk_mb",
  "sandbox_ms",
  "cpu_ms",
  "model",
  "tokens_in",
  "tokens_out",
  "tokens_cached",
  "tokens_cache_write",
  "usd_est_micro",
  "rates_version",
] as const;

/** RFC 4180 quoting, because a repo name is somebody else's string. */
function cell(value: string | number | null): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The month as CSV. The header is the schema; the money stays in whole micros. */
export function csv(rows: readonly RunRecord[]): string {
  const lines = [COLUMNS.join(",")];
  for (const run of rows) {
    const m = run.measured;
    lines.push(
      [
        run.runId,
        run.sessionId,
        run.issue,
        run.repo,
        run.project,
        run.kind,
        run.startedAt,
        run.endedAt,
        run.cpuBasis,
        m.vcpuMilli,
        m.mib,
        m.diskMb,
        m.sandboxMs,
        m.cpuMs,
        m.model,
        m.tokensIn,
        m.tokensOut,
        m.tokensCached,
        m.tokensCacheWrite,
        run.microUsd,
        run.ratesVersion,
      ]
        .map(cell)
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}
