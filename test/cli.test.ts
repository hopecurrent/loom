// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function loom(args: string[], cwd: string = root): string {
  return execFileSync(process.execPath, [join(root, "src/main.ts"), ...args], {
    encoding: "utf8",
    cwd,
  });
}

/** The CLI as a worker would run it: in a directory where `var/` is its own. */
function withWorkingDirectory(fn: (cwd: string) => void): void {
  const cwd = mkdtempSync(join(tmpdir(), "loom-cli-"));
  try {
    fn(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** Runs the command and returns the exit code and stderr, never throwing. */
function loomFails(args: string[], cwd: string): { status: number; stderr: string } {
  try {
    const stdout = loom(args, cwd);
    return { status: 0, stderr: stdout };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string };
    return { status: failure.status ?? -1, stderr: String(failure.stderr) };
  }
}

const THREE_RUNS: readonly string[][] = [
  [
    "cost", "add", "--run=r-task", "--project=loom", "--kind=task",
    "--started=2026-12-01T09:00:00Z", "--ended=2026-12-01T09:40:00Z",
    "--session=s-1", "--issue=412", "--repo=app",
    "--vcpu=2", "--mib=4096", "--disk-mb=10000", "--sandbox-ms=1800000",
    "--model=claude-sonnet-5.5", "--tokens-in=200000", "--tokens-out=20000",
    "--tokens-cached=1500000", "--tokens-cache-write=60000",
  ],
  [
    "cost", "add", "--run=r-check", "--project=loom", "--kind=check",
    "--started=2026-12-01T10:00:00Z", "--session=s-2",
    "--vcpu=1", "--mib=2048", "--sandbox-ms=600000", "--cpu-ms=240000",
  ],
  [
    "cost", "add", "--run=r-design", "--project=loom", "--kind=design",
    "--started=2026-12-15T20:00:00Z", "--session=s-1", "--issue=412",
    "--model=claude-haiku-5.5", "--tokens-in=1000000", "--tokens-out=100000",
    "--tokens-cached=2000000",
  ],
];

test("loom version prints the version and exits 0", () => {
  const out = loom(["version"]);
  assert.match(out.trim(), /^loom \d+\.\d+\.\d+$/);
});

test("loom cost add writes a row and prints what it cost", () => {
  withWorkingDirectory((cwd) => {
    const out = loom(THREE_RUNS[1], cwd);
    assert.match(out.trim(), /^run r-check reported usd_est_micro=8760 usd_est=0\.008760 /);
  });
});

test("three runs write three rows and the report totals them exactly", () => {
  withWorkingDirectory((cwd) => {
    for (const run of THREE_RUNS) loom(run, cwd);
    const out = loom(["cost", "report", "--month=2026-12"], cwd);
    assert.match(out, /^month 2026-12$/m);
    assert.match(out, /^total runs=3 usd_est_micro=1161664 usd_est=1\.161664$/m);
    assert.match(out, /^reconciled no$/m);
    assert.match(out, /^project loom runs=3 usd_est_micro=1161664/m);
    assert.match(out, /^kind task runs=1 usd_est_micro=982904/m);
    assert.match(out, /^session s-1 runs=2 usd_est_micro=1152904/m);
    assert.match(out, /^issue 412 runs=2 usd_est_micro=1152904/m);
    assert.match(out, /^issue unassigned runs=1 usd_est_micro=8760/m);
  });
});

test("the export writes one CSV per month, and twice writes the same bytes", () => {
  withWorkingDirectory((cwd) => {
    for (const run of THREE_RUNS) loom(run, cwd);
    const first = loom(["cost", "export", "--month=2026-12"], cwd);
    assert.match(first, /^export var\/costs\/2026-12\.csv rows=3 written /);
    const path = join(cwd, "var/costs/2026-12.csv");
    const bytes = readFileSync(path, "utf8");
    assert.equal(bytes.trimEnd().split("\n").length, 4);

    const second = loom(["cost", "export", "--month=2026-12"], cwd);
    assert.match(second, /unchanged/);
    assert.equal(readFileSync(path, "utf8"), bytes);
  });
});

test("a run with no rate for its kind is refused on the command line", () => {
  withWorkingDirectory((cwd) => {
    const { status, stderr } = loomFails(
      [
        "cost", "add", "--run=r-x", "--project=loom", "--kind=task",
        "--started=2026-12-01T09:00:00Z", "--model=no-such-model", "--tokens-in=1000",
      ],
      cwd,
    );
    assert.equal(status, 2);
    assert.match(stderr, /no rate for model_in/);
    // Nothing was written: the report has no rows.
    assert.match(loom(["cost", "report", "--month=2026-12"], cwd), /^total runs=0 /m);
  });
});

test("a bad month or a missing flag is refused, not guessed", () => {
  withWorkingDirectory((cwd) => {
    assert.equal(loomFails(["cost", "report", "--month=2026-13"], cwd).status, 2);
    assert.match(loomFails(["cost", "export"], cwd).stderr, /--month is required/);
    assert.equal(loomFails(["cost", "explode"], cwd).status, 2);
  });
});
