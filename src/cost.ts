// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * What a run costs, and the `loom cost` command line.
 *
 * Money is integer micro-USD. The quantities are integers, every rate is an
 * integer number of micros per unit, and the components are summed as exact
 * fractions — one rounding, at the row, and nowhere else. Nothing here reads a
 * clock, a log, or the database: the spender passes in what it measured.
 */

import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "./args.ts";
import { DEFAULT_DB, Ledger, type Project, type RunKind } from "./ledger.ts";
import { isModelKind, type Rate, type RateKind } from "./prices.ts";

export const MICRO_PER_USD = 1_000_000;

/** A refusal. Carries a message a human can act on; the command exits non-zero. */
export class CostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CostError";
  }
}

/** Looks a rate up for a kind and model, already filtered to a date. */
export type RateLookup = (kind: RateKind, model: string | null) => Rate | undefined;

/** What the spender measured. Integers only; `null` where the platform did not say. */
export interface Measured {
  /** Wall clock the sandbox existed, ms. Zero for a run on a laptop. */
  sandboxMs: number;
  /** Active CPU ms, if the platform reports it. */
  cpuMs: number | null;
  /** Provisioned vCPUs, in thousandths. 2000 is 2 vCPU. */
  vcpuMilli: number;
  /** Provisioned memory, MiB. */
  mib: number;
  /** Disk held, MB. */
  diskMb: number;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  tokensCacheWrite: number;
}

export type CpuBasis = "reported" | "wall";

export interface Estimate {
  microUsd: number;
  /** `wall` when CPU was not reported: the row says it is an estimate on shape. */
  cpuBasis: CpuBasis;
  /** Kinds with no rate in force. Empty unless the caller allowed an unpriced row. */
  unpriced: RateKind[];
}

/** A quantity is a count of something: whole, and not negative. */
function count(name: string, value: number, allowNull: false): number;
function count(name: string, value: number | null, allowNull: true): number | null;
function count(name: string, value: number | null, allowNull: boolean): number | null {
  if (value === null) {
    if (allowNull) return null;
    throw new CostError(`${name} is required`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new CostError(`${name} must be a whole number, got ${value}`);
  }
  if (value < 0) throw new CostError(`${name} cannot be negative, got ${value}`);
  return value;
}

/**
 * The measured quantities, checked. Negative or fractional quantities are
 * refused here rather than rounded, because a rounded quantity is a story.
 */
export function checkedMeasured(m: Measured): Measured {
  const model = m.model;
  if (model !== null && model.trim() === "") throw new CostError("model cannot be blank");
  return {
    sandboxMs: count("sandbox ms", m.sandboxMs, false),
    cpuMs: count("cpu ms", m.cpuMs, true),
    vcpuMilli: count("vcpu", m.vcpuMilli, false),
    mib: count("memory", m.mib, false),
    diskMb: count("disk", m.diskMb, false),
    model,
    tokensIn: count("tokens in", m.tokensIn, false),
    tokensOut: count("tokens out", m.tokensOut, false),
    tokensCached: count("tokens cached", m.tokensCached, false),
    tokensCacheWrite: count("tokens cache write", m.tokensCacheWrite, false),
  };
}

/** One priced quantity, as an exact fraction of a micro-USD. */
interface Part {
  kind: RateKind;
  quantity: number;
  rate: Rate;
  numerator: bigint;
  denominator: bigint;
}

function part(
  m: Measured,
  lookup: RateLookup,
  kind: RateKind,
  quantity: number,
  numerator: bigint,
  denominator: bigint,
  missing: RateKind[] | null,
): Part | null {
  if (quantity === 0) return null;
  const rate = lookup(kind, isModelKind(kind) ? m.model : null);
  if (rate === undefined) {
    const what = isModelKind(kind) ? `${kind} for model ${m.model ?? "(none)"}` : kind;
    if (missing === null) throw new CostError(`no rate for ${what}; refusing to guess a price`);
    missing.push(kind);
    return null;
  }
  if (!Number.isSafeInteger(rate.microUsdPerUnit) || rate.microUsdPerUnit < 0) {
    throw new CostError(`rate for ${kind} is not a whole micro-USD: ${rate.microUsdPerUnit}`);
  }
  return {
    kind,
    quantity,
    rate,
    numerator: numerator * BigInt(rate.microUsdPerUnit),
    denominator,
  };
}

const MS_PER_HOUR = 3_600_000n;
const MS_PER_DAY = 86_400_000n;
const MILLI_PER_UNIT = 1000n;
const MIB_PER_GIB = 1024n;
const MB_PER_GB = 1000n;
const TOKENS_PER_MTOK = 1_000_000n;

/**
 * Price a run. Throws `CostError` when a quantity has no rate — a run is refused,
 * never priced at zero or at a remembered value.
 */
export function estimate(
  m: Measured,
  lookup: RateLookup,
  options: { allowUnpriced?: boolean } = {},
): Estimate {
  const q = checkedMeasured(m);
  // `null` means a rate is required. An array collects the kinds that have none,
  // so the row can say which part of it no price reached.
  const missing: RateKind[] | null = options.allowUnpriced === true ? [] : null;

  const tokens =
    q.tokensIn + q.tokensOut + q.tokensCached + q.tokensCacheWrite;
  if (tokens > 0 && q.model === null) {
    throw new CostError("tokens were spent but no model is named; refusing to guess a price");
  }

  const cpuBasis: CpuBasis = q.cpuMs === null ? "wall" : "reported";
  const cpuMs = q.cpuMs ?? q.sandboxMs;

  const parts = [
    // vcpu_h = (ms / 3.6e6) × (vcpu_milli / 1000)
    part(q, lookup, "container_cpu", cpuMs, BigInt(cpuMs) * BigInt(q.vcpuMilli), MS_PER_HOUR * MILLI_PER_UNIT, missing),
    // gib_h = (ms / 3.6e6) × (mib / 1024); memory is provisioned for the wall clock
    part(q, lookup, "container_mem", q.sandboxMs, BigInt(q.sandboxMs) * BigInt(q.mib), MS_PER_HOUR * MIB_PER_GIB, missing),
    // gb_day = (ms / 86.4e6) × (mb / 1000)
    part(q, lookup, "container_disk", q.sandboxMs, BigInt(q.sandboxMs) * BigInt(q.diskMb), MS_PER_DAY * MB_PER_GB, missing),
    part(q, lookup, "model_in", q.tokensIn, BigInt(q.tokensIn), TOKENS_PER_MTOK, missing),
    part(q, lookup, "model_out", q.tokensOut, BigInt(q.tokensOut), TOKENS_PER_MTOK, missing),
    part(q, lookup, "model_cached", q.tokensCached, BigInt(q.tokensCached), TOKENS_PER_MTOK, missing),
    part(q, lookup, "model_write", q.tokensCacheWrite, BigInt(q.tokensCacheWrite), TOKENS_PER_MTOK, missing),
  ].filter((p): p is Part => p !== null);

  if (parts.length === 0 && (missing ?? []).length === 0) {
    throw new CostError("nothing was measured: a run with no quantity is not a cost row");
  }

  // Sum the components exactly, then round the sum once. Rounding each component
  // first would drift, and a ledger that drifts does not add up to the invoice.
  let denominator = 1n;
  for (const p of parts) denominator = lcm(denominator, p.denominator);
  let numerator = 0n;
  for (const p of parts) numerator += p.numerator * (denominator / p.denominator);

  const rounded = roundHalfUp(numerator, denominator);
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CostError(`cost ${rounded} micro-USD does not fit in a safe integer`);
  }
  return { microUsd: Number(rounded), cpuBasis, unpriced: missing ?? [] };
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

function lcm(a: bigint, b: bigint): bigint {
  return (a / gcd(a, b)) * b;
}

/** Half up, on a non-negative fraction: 0.5 of a micro becomes one micro. */
function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) {
    throw new CostError(`cannot round ${numerator}/${denominator}`);
  }
  return (2n * numerator + denominator) / (2n * denominator);
}

/** Micros as dollars, for a human. Never used to compute. */
export function formatMicros(micros: number): string {
  const sign = micros < 0 ? "-" : "";
  const abs = Math.abs(micros);
  return `${sign}${Math.floor(abs / MICRO_PER_USD)}.${String(abs % MICRO_PER_USD).padStart(6, "0")}`;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const UTC_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** A month as the ledger keys it, `YYYY-MM`. */
export function parseMonth(value: string): string {
  if (!MONTH.test(value)) throw new CostError(`month must be YYYY-MM, got "${value}"`);
  return value;
}

/** A UTC timestamp. UTC because the month is the first seven characters. */
export function parseStamp(flag: string, value: string): string {
  if (!UTC_STAMP.test(value) || Number.isNaN(Date.parse(value))) {
    throw new CostError(`${flag} must be an ISO UTC timestamp like 2026-12-01T09:00:00Z, got "${value}"`);
  }
  return value;
}

/** vCPUs from the command line, to thousandths, without going through a float. */
export function parseVcpu(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (match === null) throw new CostError(`vcpu must be a number with at most 3 decimals, got "${value}"`);
  const whole = match[1] ?? "0";
  const frac = (match[2] ?? "").padEnd(3, "0");
  const milli = Number(whole) * 1000 + Number(frac);
  if (!Number.isSafeInteger(milli)) throw new CostError(`vcpu is out of range: "${value}"`);
  return milli;
}

function flagValue(flags: Record<string, string | true>, name: string): string | undefined {
  const value = flags[name];
  if (value === true) throw new CostError(`--${name} needs a value`);
  return value;
}

function requiredFlag(flags: Record<string, string | true>, name: string): string {
  const value = flagValue(flags, name);
  if (value === undefined) throw new CostError(`--${name} is required`);
  return value;
}

function countFlag(flags: Record<string, string | true>, name: string): number {
  const value = flagValue(flags, name);
  if (value === undefined) return 0;
  if (!/^\d+$/.test(value)) throw new CostError(`--${name} must be a whole number, got "${value}"`);
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new CostError(`--${name} is out of range: "${value}"`);
  return n;
}

const KINDS: readonly RunKind[] = ["design", "task", "fix", "check"];

function projectFlag(flags: Record<string, string | true>): Project {
  const value = requiredFlag(flags, "project");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value)) {
    throw new CostError(`--project must be lower-case letters, digits and dashes, got "${value}"`);
  }
  return value;
}

function runKindFlag(flags: Record<string, string | true>): RunKind {
  const value = requiredFlag(flags, "kind");
  if (!(KINDS as readonly string[]).includes(value)) {
    throw new CostError(`--kind must be one of ${KINDS.join(", ")}, got "${value}"`);
  }
  return value as RunKind;
}

const USAGE = `loom cost add --run=ID --project=<name> --kind=design|task|fix|check
              --started=2026-12-01T09:00:00Z [--ended=...] [--session=ID] [--issue=N] [--repo=NAME]
              [--vcpu=2] [--mib=4096] [--disk-mb=10240] [--sandbox-ms=1800000] [--cpu-ms=900000]
              [--model=ID] [--tokens-in=N] [--tokens-out=N] [--tokens-cached=N] [--tokens-cache-write=N]
loom cost report [--month=YYYY-MM]
loom cost export --month=YYYY-MM`;

/**
 * `loom cost …`, run from the current directory: `var/loom.db` holds the ledger,
 * `var/costs/YYYY-MM.csv` is what accounting reads. Returns an exit code.
 */
export function costCommand(argv: readonly string[]): number {
  const { command: sub, flags } = parseArgs(argv);
  const dbPath = join(process.cwd(), DEFAULT_DB);
  try {
    switch (sub) {
      case "add":
        return addCommand(flags, dbPath);
      case "report":
        return reportCommand(flags, dbPath);
      case "export":
        return exportCommand(flags, dbPath);
      case "help":
        console.log(USAGE);
        return 0;
      default:
        console.error(`loom cost: unknown subcommand "${sub}"`);
        console.error(USAGE);
        return 2;
    }
  } catch (error) {
    if (error instanceof CostError) {
      console.error(`loom cost ${sub}: ${error.message}`);
      return 2;
    }
    throw error;
  }
}

function addCommand(flags: Record<string, string | true>, dbPath: string): number {
  const ledger = Ledger.open(dbPath);
  try {
    const added = ledger.addRun({
      runId: requiredFlag(flags, "run"),
      project: projectFlag(flags),
      kind: runKindFlag(flags),
      startedAt: parseStamp("--started", requiredFlag(flags, "started")),
      endedAt: flagValue(flags, "ended") === undefined
        ? null
        : parseStamp("--ended", requiredFlag(flags, "ended")),
      sessionId: flagValue(flags, "session") ?? null,
      issue: flagValue(flags, "issue") === undefined ? null : countFlag(flags, "issue"),
      repo: flagValue(flags, "repo") ?? null,
      measured: {
        sandboxMs: countFlag(flags, "sandbox-ms"),
        cpuMs: flagValue(flags, "cpu-ms") === undefined ? null : countFlag(flags, "cpu-ms"),
        vcpuMilli: flagValue(flags, "vcpu") === undefined ? 0 : parseVcpu(requiredFlag(flags, "vcpu")),
        mib: countFlag(flags, "mib"),
        diskMb: countFlag(flags, "disk-mb"),
        model: flagValue(flags, "model") ?? null,
        tokensIn: countFlag(flags, "tokens-in"),
        tokensOut: countFlag(flags, "tokens-out"),
        tokensCached: countFlag(flags, "tokens-cached"),
        tokensCacheWrite: countFlag(flags, "tokens-cache-write"),
      },
    });
    console.log(
      `run ${added.runId} ${added.cpuBasis} usd_est_micro=${added.microUsd} usd_est=${formatMicros(added.microUsd)} rates=${added.ratesVersion}`,
    );
    return 0;
  } finally {
    ledger.close();
  }
}

function reportCommand(flags: Record<string, string | true>, dbPath: string): number {
  const month = flagValue(flags, "month");
  const ledger = Ledger.open(dbPath);
  try {
    const report = ledger.report(month === undefined ? null : parseMonth(month));
    console.log(`month ${report.month ?? "all"}`);
    console.log(
      `total runs=${report.runs} usd_est_micro=${report.microUsd} usd_est=${formatMicros(report.microUsd)}`,
    );
    if (report.reconciled.length === 0) {
      console.log("reconciled no");
    } else {
      for (const r of report.reconciled) {
        console.log(
          `reconciled yes provider=${r.provider} usd_actual_micro=${r.microUsd} usd_actual=${formatMicros(r.microUsd)}`,
        );
      }
    }
    for (const [label, buckets] of [
      ["project", report.byProject],
      ["kind", report.byKind],
      ["session", report.bySession],
      ["issue", report.byIssue],
    ] as const) {
      for (const b of buckets) {
        console.log(
          `${label} ${b.key} runs=${b.runs} usd_est_micro=${b.microUsd} usd_est=${formatMicros(b.microUsd)}`,
        );
      }
    }
    return 0;
  } finally {
    ledger.close();
  }
}

function exportCommand(flags: Record<string, string | true>, dbPath: string): number {
  const month = parseMonth(requiredFlag(flags, "month"));
  const ledger = Ledger.open(dbPath);
  try {
    const written = ledger.exportMonth(month);
    console.log(
      `export ${written.path} rows=${written.rows} ${written.changed ? "written" : "unchanged"} bytes=${written.bytes}`,
    );
    return 0;
  } finally {
    ledger.close();
  }
}

/**
 * Write `text` to `path` so that a second call with the same text is a no-op and
 * leaves the same bytes: a temp file in the same directory, then a rename.
 */
export function writeIfChanged(path: string, text: string): { changed: boolean; bytes: number } {
  const bytes = Buffer.byteLength(text, "utf8");
  try {
    if (readFileSync(path, "utf8") === text) return { changed: false, bytes };
  } catch {
    // missing is the normal case the first time
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  try {
    writeFileSync(tmp, text, { encoding: "utf8" });
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  return { changed: true, bytes };
}
