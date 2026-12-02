// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CostError, MICRO_PER_USD } from "../src/cost.ts";
import { Ledger, SCHEMA_VERSION, csv } from "../src/ledger.ts";
import type { RunInput } from "../src/ledger.ts";
import { PRICES, PRICES_SOURCE_DATE } from "../src/prices.ts";

/** Three synthetic runs, and the arithmetic each one is supposed to come to. */
const RUNS: readonly (RunInput & { expectMicros: number })[] = [
  {
    runId: "r-task",
    project: "loom",
    kind: "task",
    startedAt: "2026-12-01T09:00:00Z",
    endedAt: "2026-12-01T09:40:00Z",
    sessionId: "s-1",
    issue: 412,
    repo: "app",
    measured: {
      sandboxMs: 1_800_000,
      cpuMs: null,
      vcpuMilli: 2000,
      mib: 4096,
      diskMb: 10_000,
      model: "claude-sonnet-5.5",
      tokensIn: 200_000,
      tokensOut: 20_000,
      tokensCached: 1_500_000,
      tokensCacheWrite: 60_000,
    },
    // cpu 2 vCPU × 0.5 h = 50,400; mem 4 GiB × 0.5 h = 32,400;
    // disk 10 GB × 0.020833 d = 104.166…; tokens 400,000 + 200,000 + 150,000 + 150,000
    expectMicros: 982_904,
  },
  {
    runId: "r-check",
    project: "loom",
    kind: "check",
    startedAt: "2026-12-01T10:00:00Z",
    endedAt: "2026-12-01T10:10:00Z",
    sessionId: "s-2",
    issue: null,
    repo: null,
    measured: {
      sandboxMs: 600_000,
      cpuMs: 240_000,
      vcpuMilli: 1000,
      mib: 2048,
      diskMb: 0,
      model: null,
      tokensIn: 0,
      tokensOut: 0,
      tokensCached: 0,
      tokensCacheWrite: 0,
    },
    // cpu 240,000 ms at 1 vCPU = 3,360; mem 2 GiB × 1/6 h = 5,400
    expectMicros: 8_760,
  },
  {
    runId: "r-design",
    project: "loom",
    kind: "design",
    startedAt: "2026-12-15T20:00:00Z",
    endedAt: null,
    sessionId: "s-1",
    issue: 412,
    repo: null,
    measured: {
      sandboxMs: 0,
      cpuMs: null,
      vcpuMilli: 0,
      mib: 0,
      diskMb: 0,
      model: "claude-haiku-5.5",
      tokensIn: 1_000_000,
      tokensOut: 100_000,
      tokensCached: 2_000_000,
      tokensCacheWrite: 0,
    },
    // a design hour on a laptop: tokens only, 100,000 + 50,000 + 20,000
    expectMicros: 170_000,
  },
];

const TOTAL = RUNS.reduce((sum, run) => sum + run.expectMicros, 0);

function withLedger(fn: (ledger: Ledger, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-ledger-"));
  try {
    fn(Ledger.open(join(dir, "var/loom.db")), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function seed(ledger: Ledger): void {
  for (const run of RUNS) {
    const added = ledger.addRun(run);
    assert.equal(added.microUsd, run.expectMicros, run.runId);
  }
}

test("the schema is one file and four tables", () => {
  withLedger((ledger, dir) => {
    ledger.close();
    const db = new DatabaseSync(join(dir, "var/loom.db"));
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((row) => String(row.name));
      assert.deepEqual(tables, ["rates", "reconciliations", "runs", "sessions"]);
      assert.equal(
        Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version),
        SCHEMA_VERSION,
      );
      const columns = (table: string): string[] =>
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((row) => String(row.name));
      for (const column of ["project", "kind", "usd_est_micro", "usd_actual_micro", "rates_version"]) {
        assert.ok(columns("runs").includes(column), `runs.${column}`);
      }
      for (const column of ["session_id", "issues", "usd_est_micro"]) {
        assert.ok(columns("sessions").includes(column), `sessions.${column}`);
      }
      for (const column of ["month", "provider", "usd_actual_micro"]) {
        assert.ok(columns("reconciliations").includes(column), `reconciliations.${column}`);
      }
      for (const column of ["effective_from", "kind", "model", "unit", "micro_usd_per_unit"]) {
        assert.ok(columns("rates").includes(column), `rates.${column}`);
      }
    } finally {
      db.close();
    }
  });
});

test("the shipped prices seed the rates table once", () => {
  withLedger((ledger, dir) => {
    ledger.close();
    Ledger.open(join(dir, "var/loom.db")).close();
    const db = new DatabaseSync(join(dir, "var/loom.db"));
    try {
      const count = Number(
        (db.prepare("SELECT count(*) AS n FROM rates").get() as { n: number }).n,
      );
      assert.equal(count, PRICES.length);
    } finally {
      db.close();
    }
  });
});

test("three synthetic runs total an exact number of micro-USD", () => {
  withLedger((ledger) => {
    seed(ledger);
    const report = ledger.report("2026-12");
    assert.equal(report.runs, 3);
    assert.equal(report.microUsd, 1_161_664);
    assert.equal(report.microUsd, TOTAL);
    assert.equal(report.reconciled.length, 0);

    // The parts add up to the whole, by project, kind, session and issue.
    const sum = (buckets: { microUsd: number }[]): number =>
      buckets.reduce((total, bucket) => total + bucket.microUsd, 0);
    for (const buckets of [report.byProject, report.byKind, report.bySession, report.byIssue]) {
      assert.equal(sum(buckets), report.microUsd);
    }

    assert.deepEqual(report.byProject, [{ key: "loom", runs: 3, microUsd: TOTAL }]);
    assert.deepEqual(report.byKind, [
      { key: "check", runs: 1, microUsd: 8_760 },
      { key: "design", runs: 1, microUsd: 170_000 },
      { key: "task", runs: 1, microUsd: 982_904 },
    ]);
    assert.deepEqual(report.bySession, [
      { key: "s-1", runs: 2, microUsd: 1_152_904 },
      { key: "s-2", runs: 1, microUsd: 8_760 },
    ]);
    assert.deepEqual(report.byIssue, [
      { key: "412", runs: 2, microUsd: 1_152_904 },
      { key: "unassigned", runs: 1, microUsd: 8_760 },
    ]);
  });
});

test("every row is whole micros, and says which prices priced it and how cpu was taken", () => {
  withLedger((ledger) => {
    seed(ledger);
    for (const row of ledger.runs()) {
      assert.equal(Number.isSafeInteger(row.microUsd), true);
      assert.ok(row.microUsd >= 0);
      assert.equal(row.ratesVersion, "2026-11-29.1");
    }
    assert.equal(ledger.runs()[0]?.cpuBasis, "wall");
    assert.equal(ledger.runs()[1]?.cpuBasis, "reported");
  });
});

test("the sessions table follows its runs", () => {
  withLedger((ledger, dir) => {
    seed(ledger);
    ledger.close();
    const db = new DatabaseSync(join(dir, "var/loom.db"));
    try {
      const rows = db.prepare("SELECT * FROM sessions ORDER BY session_id").all();
      assert.deepEqual(
        rows.map((row) => ({
          session: String(row.session_id),
          started: String(row.started_at),
          ended: row.ended_at === null ? null : String(row.ended_at),
          issues: Number(row.issues),
          micros: Number(row.usd_est_micro),
        })),
        [
          {
            session: "s-1",
            started: "2026-12-01T09:00:00Z",
            ended: "2026-12-01T09:40:00Z",
            issues: 1,
            micros: 1_152_904,
          },
          {
            session: "s-2",
            started: "2026-12-01T10:00:00Z",
            ended: "2026-12-01T10:10:00Z",
            issues: 0,
            micros: 8_760,
          },
        ],
      );
    } finally {
      db.close();
    }
  });
});

test("a run is written once: the same run id twice is refused", () => {
  withLedger((ledger) => {
    seed(ledger);
    assert.throws(() => ledger.addRun(RUNS[0]), /already in the ledger/);
    assert.equal(ledger.runs().length, 3);
  });
});

test("a run with no rate writes an unpriced row when the deployment allows it", () => {
  withLedger((ledger) => {
    const row = ledger.addRun(
      {
        ...(RUNS[2] as RunInput),
        runId: "r-unpriced",
        measured: { ...(RUNS[2] as RunInput).measured, model: "no-such-model" },
      },
      { allowUnpriced: true },
    );
    assert.equal(row.microUsd, 0, "no price is invented for a model with no rate");
    assert.equal(row.ratesVersion, "unpriced", "the row says no price reached it");
    const written = ledger.runs();
    assert.equal(written.length, 1);
    assert.equal(written[0]?.measured.model, "no-such-model");
    assert.ok((written[0]?.measured.tokensIn ?? 0) > 0, "the usage is still recorded");
  });
});

test("a run with no rate leaves nothing behind", () => {
  withLedger((ledger) => {
    assert.throws(
      () =>
        ledger.addRun({
          ...(RUNS[2] as RunInput),
          runId: "r-unknown",
          measured: { ...(RUNS[2] as RunInput).measured, model: "no-such-model" },
        }),
      CostError,
    );
    assert.deepEqual(ledger.runs(), []);
    assert.throws(
      () =>
        ledger.addRun({
          ...(RUNS[2] as RunInput),
          runId: "r-early",
          startedAt: "2026-01-05T00:00:00Z",
        }),
      /no rate/,
    );
    assert.deepEqual(ledger.runs(), []);
  });
});

test("a run that ends before it starts is refused", () => {
  withLedger((ledger) => {
    assert.throws(
      () =>
        ledger.addRun({
          ...(RUNS[1] as RunInput),
          runId: "r-backwards",
          endedAt: "2026-12-01T09:59:59Z",
        }),
      /ends before it starts/,
    );
    assert.deepEqual(ledger.runs(), []);
  });
});

test("a new rate row prices the runs after it, and only those", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-rates-"));
  try {
    const dbPath = join(dir, "var/loom.db");
    const first = Ledger.open(dbPath);
    const early = first.addRun(RUNS[2]);
    first.close();

    const db = new DatabaseSync(dbPath);
    db.prepare(
      `INSERT INTO rates (effective_from, kind, model, unit, micro_usd_per_unit, prices_version, source_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run("2026-12-10", "model_in", "claude-haiku-5.5", "mtok", 200_000, "2026-12-10.1", "2026-12-10");
    db.close();

    const second = Ledger.open(dbPath);
    const late = second.addRun({
      ...(RUNS[2] as RunInput),
      runId: "r-design-late",
      startedAt: "2026-12-11T20:00:00Z",
    });
    second.close();

    assert.equal(early.microUsd, 170_000);
    // input doubled, the other two rates unchanged: 200,000 + 50,000 + 20,000
    assert.equal(late.microUsd, 270_000);
    // The row says which prices were in force on its date.
    assert.equal(early.ratesVersion, "2026-11-29.1");
    assert.equal(late.ratesVersion, "2026-12-10.1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the reconciliation is what the invoice said, next to the estimate", () => {
  withLedger((ledger, dir) => {
    seed(ledger);
    const dbPath = join(dir, "var/loom.db");
    const db = new DatabaseSync(dbPath);
    db.prepare(
      "INSERT INTO reconciliations (month, provider, usd_actual_micro, note) VALUES (?, ?, ?, ?)",
    ).run("2026-12", "e2b", 1_000_000, "invoice 2026-12");
    db.close();

    const report = Ledger.open(dbPath).report("2026-12");
    assert.equal(report.microUsd, 1_161_664);
    assert.deepEqual(report.reconciled, [{ provider: "e2b", microUsd: 1_000_000 }]);
  });
});

test("a month holds only its own runs", () => {
  withLedger((ledger) => {
    seed(ledger);
    ledger.addRun({
      ...(RUNS[2] as RunInput),
      runId: "r-january",
      startedAt: "2027-01-02T09:00:00Z",
      endedAt: "2027-01-02T09:30:00Z",
    });
    assert.equal(ledger.report("2026-12").microUsd, TOTAL);
    assert.equal(ledger.report("2027-01").runs, 1);
    assert.equal(ledger.report(null).runs, 4);
    assert.equal(ledger.report("2026-02").runs, 0);
  });
});

test("a repeated export writes the same bytes", () => {
  withLedger((ledger, dir) => {
    seed(ledger);
    const costs = join(dir, "var/costs");
    const first = ledger.exportMonth("2026-12", costs);
    const before = readFileSync(first.path, "utf8");
    assert.equal(first.rows, 3);
    assert.equal(first.changed, true);

    const second = ledger.exportMonth("2026-12", costs);
    const after = readFileSync(second.path, "utf8");
    assert.equal(second.changed, false);
    assert.equal(after, before);

    // A fresh ledger over the same database exports the same bytes too.
    ledger.close();
    const reopened = Ledger.open(join(dir, "var/loom.db"));
    const third = reopened.exportMonth("2026-12", costs);
    assert.equal(third.changed, false);
    assert.equal(readFileSync(third.path, "utf8"), before);

    const lines = before.trimEnd().split("\n");
    assert.equal(lines.length, 4);
    const columns = (lines[0]).split(",");
    const est = columns.indexOf("usd_est_micro");
    assert.ok(est > 0, "the header names the money");
    const exported = lines.slice(1).map((line) => Number(line.split(",")[est]));
    assert.deepEqual(exported, [982_904, 8_760, 170_000]);
    assert.equal(
      exported.reduce((total, micros) => total + micros, 0),
      TOTAL,
    );
  });
});

test("the export follows the ledger: a new run changes the file", () => {
  withLedger((ledger, dir) => {
    seed(ledger);
    const costs = join(dir, "var/costs");
    const first = ledger.exportMonth("2026-12", costs);
    const before = readFileSync(first.path, "utf8");
    ledger.addRun({
      ...(RUNS[1] as RunInput),
      runId: "r-check-2",
      startedAt: "2026-12-02T10:00:00Z",
      endedAt: "2026-12-02T10:10:00Z",
      sessionId: null,
      issue: 413,
    });
    const second = ledger.exportMonth("2026-12", costs);
    assert.equal(second.changed, true);
    assert.equal(second.rows, 4);
    assert.notEqual(readFileSync(second.path, "utf8"), before);
    assert.equal(ledger.report("2026-12").microUsd, TOTAL + 8_760);
  });
});

test("a cell that would break the CSV is quoted", () => {
  withLedger((ledger, dir) => {
    ledger.addRun({
      ...(RUNS[1] as RunInput),
      runId: "r,quoted",
      repo: 'weird,"repo"',
      startedAt: "2027-01-04T10:00:00Z",
      endedAt: "2027-01-04T10:10:00Z",
      sessionId: null,
      issue: null,
    });
    const written = ledger.exportMonth("2027-01", join(dir, "var/costs"));
    const text = readFileSync(written.path, "utf8");
    assert.ok(text.includes('"r,quoted"'), text);
    assert.ok(text.includes('"weird,""repo"""'), text);
    assert.equal(text.trimEnd().split("\n").length, 2);
  });
});

test("the CSV has one header and no rows for a month with no spend", () => {
  withLedger((ledger, dir) => {
    seed(ledger);
    const written = ledger.exportMonth("2026-02", join(dir, "var/costs"));
    assert.equal(written.rows, 0);
    const text = readFileSync(written.path, "utf8");
    assert.equal(text.trimEnd().split("\n").length, 1);
    assert.ok(text.startsWith("run_id,"));
  });
});

test("the export carries whole micros, never a float", () => {
  assert.equal(MICRO_PER_USD, 1_000_000);
  withLedger((ledger, dir) => {
    // An odd shape gives a cost that is not a whole number of cents.
    ledger.addRun({
      ...(RUNS[1] as RunInput),
      runId: "r-odd",
      measured: { ...(RUNS[1] as RunInput).measured, vcpuMilli: 1_009 },
    });
    const written = ledger.exportMonth("2026-12", join(dir, "var/costs"));
    const text = readFileSync(written.path, "utf8");
    assert.equal(csv(ledger.runs("2026-12")), text);
    const cell = text.trimEnd().split("\n")[1]?.split(",").at(-2);
    assert.equal(typeof cell, "string");
    assert.match(cell as string, /^\d+$/, `money cell "${cell}" is a whole count of micros`);
    assert.ok(Number(cell) > 0);
  });
});

test("the rate in force comes from the row, not from a constant", () => {
  withLedger((ledger) => {
    assert.equal(ledger.rateLookup(PRICES_SOURCE_DATE)("container_cpu", null)?.unit, "vcpu_h");
    assert.equal(ledger.rateLookup("2026-01-01")("container_cpu", null), undefined);
  });
});
