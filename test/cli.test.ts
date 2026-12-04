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
    "--started=2026-12-03T09:00:00Z", "--ended=2026-12-03T09:40:00Z",
    "--weaver=s-1", "--issue=412", "--repo=app",
    "--vcpu=2", "--mib=4096", "--disk-mb=10000", "--sandbox-ms=1800000",
    "--model=deepseek-v4-pro", "--tokens-in=200000", "--tokens-out=20000",
    "--tokens-cached=1500000", "--tokens-cache-write=60000",
  ],
  [
    "cost", "add", "--run=r-check", "--project=loom", "--kind=check",
    "--started=2026-12-03T10:00:00Z", "--weaver=s-2",
    "--vcpu=1", "--mib=2048", "--sandbox-ms=600000", "--cpu-ms=240000",
  ],
  [
    "cost", "add", "--run=r-design", "--project=loom", "--kind=design",
    "--started=2026-12-15T20:00:00Z", "--weaver=s-1", "--issue=412",
    "--model=deepseek-v4.1-flash-1017", "--tokens-in=1000000", "--tokens-out=100000",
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
    assert.match(out, /^total runs=3 usd_est_micro=637542 usd_est=0\.637542$/m);
    assert.match(out, /^reconciled no$/m);
    assert.match(out, /^project loom runs=3 usd_est_micro=637542/m);
    assert.match(out, /^kind task runs=1 usd_est_micro=586782/m);
    assert.match(out, /^weaver s-1 runs=2 usd_est_micro=628782/m);
    assert.match(out, /^issue 412 runs=2 usd_est_micro=628782/m);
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
        "--started=2026-12-03T09:00:00Z", "--model=no-such-model", "--tokens-in=1000",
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

const ENQUEUE_J1: readonly string[] = [
  "enqueue", "--id=j1", "--repo=app", "--task=specs/feature.md",
];

test("loom cancel takes a queued job, exits 0, and records the reason", () => {
  withWorkingDirectory((cwd) => {
    loom([...ENQUEUE_J1], cwd);
    const out = loom(["cancel", "j1", "--reason=the brief no longer matches"], cwd);
    assert.match(out, /^cancelled j1 fence 1/);
    assert.match(loom(["events"], cwd), /cancelled j1/);
  });
});

test("loom cancel refuses a terminal job and an unknown id with exit 1, and no id with exit 2", () => {
  withWorkingDirectory((cwd) => {
    loom([...ENQUEUE_J1], cwd);
    assert.equal(loom(["cancel", "j1"], cwd).startsWith("cancelled j1"), true);

    const again = loomFails(["cancel", "j1"], cwd);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /j1 is cancelled/);

    const unknown = loomFails(["cancel", "no-such-job"], cwd);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /no job no-such-job/);

    const missing = loomFails(["cancel"], cwd);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /cancel needs a job id/);

    // The queued job is gone: a worker has nothing to claim.
    assert.match(loom(["claim", "--worker=w1"], cwd), /^nothing to claim/);
  });
});

test("loom cancel refuses a leased job's hold and finish, and a finished job", () => {
  withWorkingDirectory((cwd) => {
    loom([...ENQUEUE_J1], cwd);
    // `claimed <job> <worker> <fence> <until>`
    const claimed = loom(["claim", "--worker=w1"], cwd).trim().split(" ");
    const fence = claimed[3] ?? "";
    assert.equal(loom(["cancel", "j1"], cwd).startsWith("cancelled j1"), true);
    assert.equal(loomFails(["hold", "j1", `--fence=${fence}`], cwd).status, 1);
    assert.equal(loomFails(["done", "j1", `--fence=${fence}`], cwd).status, 1);

    loom(["enqueue", "--id=j2", "--repo=app", "--task=specs/feature.md"], cwd);
    const second = loom(["claim", "--worker=w1"], cwd).trim().split(" ");
    assert.equal(second[0], "claimed", "the store hands out the queued job");
    assert.equal(second[1], "j2");
    const finished = loom(
      ["done", "j2", `--fence=${second[3] ?? ""}`, "--branch=job/j2", "--head=abc"],
      cwd,
    );
    assert.match(finished, /^succeeded j2/);
    const terminal = loomFails(["cancel", "j2"], cwd);
    assert.equal(terminal.status, 1);
    assert.match(terminal.stderr, /j2 is succeeded/);
  });
});
