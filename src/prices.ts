// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The rates, as data: integer micro-USD per unit, with a version and a source
 * date. Nothing here rounds, and nothing here guesses: a kind with no rate is
 * refused by `estimate`, not priced at zero.
 *
 * One delta from `plan/costs.md`, deliberate: that sketch stores `usd REAL` and
 * names the per-second units. Per-second prices are not whole micro-USD
 * ($0.0000045/GiB/s, $0.0000131/core/s), so a rate in whole micros needs the
 * larger unit — the hour for compute, the day for disk, the million tokens for a
 * model. Each rate says its unit; the money stays an integer.
 */

/** Bumped whenever a rate changes, so every row says which prices priced it. */
export const PRICES_VERSION = "2026-11-29.1";

/** The date the numbers below were read from the sources. */
export const PRICES_SOURCE_DATE = "2026-11-29";

/** Where they came from, so a rate can be argued with. */
export const PRICES_SOURCE = [
  "research/02-hosting.md (E2B: $0.000014/vCPU/s + $0.0000045/GiB/s)",
  "research/03-cache-and-disk.md (R2: $0.015/GB-month)",
  "research/05-model-cost.md (per-million-token table, 2026-11-29)",
].join("; ");

/** What a rate prices. Compute kinds are provisioned shape; model kinds are tokens. */
export type RateKind =
  | "container_cpu"
  | "container_mem"
  | "container_disk"
  | "model_in"
  | "model_out"
  | "model_cached"
  | "model_write";

export const COMPUTE_KINDS: readonly RateKind[] = [
  "container_cpu",
  "container_mem",
  "container_disk",
];

export const MODEL_KINDS: readonly RateKind[] = [
  "model_in",
  "model_out",
  "model_cached",
  "model_write",
];

export const RATE_KINDS: readonly RateKind[] = [...COMPUTE_KINDS, ...MODEL_KINDS];

/** The denominator a rate is quoted in. A quantity is converted to this unit. */
export type RateUnit = "vcpu_h" | "gib_h" | "gb_day" | "mtok";

/** The key compute rates carry instead of a model name. */
export const ANY_MODEL = "*";

export interface Rate {
  /** The day this price applies from. A price change is a new row, not an edit. */
  readonly effectiveFrom: string;
  readonly kind: RateKind;
  /** A model id, or `ANY_MODEL` for compute. */
  readonly model: string;
  readonly unit: RateUnit;
  /** Whole micro-USD per `unit`. Integer, never negative. */
  readonly microUsdPerUnit: number;
}

/** One model's token rates, in micro-USD per million tokens. */
function modelRates(
  name: string,
  input: number,
  output: number,
  cached: number,
  write: number | null,
): Rate[] {
  const base = { effectiveFrom: PRICES_SOURCE_DATE, model: name, unit: "mtok" as const };
  const rates: Rate[] = [
    { ...base, kind: "model_in", microUsdPerUnit: input },
    { ...base, kind: "model_out", microUsdPerUnit: output },
    { ...base, kind: "model_cached", microUsdPerUnit: cached },
  ];
  // A provider that does not charge for a cache write has no rate for one; a row
  // with cache writes on that model is refused rather than priced at zero.
  if (write !== null) rates.push({ ...base, kind: "model_write", microUsdPerUnit: write });
  return rates;
}

/**
 * The shipped rates. `$x per million tokens` is the same integer as
 * `x_000000 micro-USD per million tokens`, which is why the model unit is `mtok`:
 * Haiku input at $0.10/M is 100,000 micros/M, exactly.
 */
export const PRICES: readonly Rate[] = [
  {
    effectiveFrom: PRICES_SOURCE_DATE,
    kind: "container_cpu",
    model: ANY_MODEL,
    unit: "vcpu_h",
    // $0.000014/vCPU/s × 3600 = $0.0504/vCPU-hour = 50,400 micro-USD.
    microUsdPerUnit: 50_400,
  },
  {
    effectiveFrom: PRICES_SOURCE_DATE,
    kind: "container_mem",
    model: ANY_MODEL,
    unit: "gib_h",
    // $0.0000045/GiB/s × 3600 = $0.0162/GiB-hour = 16,200 micro-USD.
    microUsdPerUnit: 16_200,
  },
  {
    effectiveFrom: PRICES_SOURCE_DATE,
    kind: "container_disk",
    model: ANY_MODEL,
    unit: "gb_day",
    // $0.015/GB-month ÷ 30 = $0.0005/GB-day = 500 micro-USD.
    microUsdPerUnit: 500,
  },
  ...modelRates("claude-opus-5.5", 4_000_000, 20_000_000, 200_000, 5_000_000),
  ...modelRates("claude-sonnet-5.5", 2_000_000, 10_000_000, 100_000, 2_500_000),
  ...modelRates("claude-haiku-5.5", 100_000, 500_000, 10_000, 125_000),
  ...modelRates("claude-haiku-5.5-long", 500_000, 2_500_000, 50_000, 625_000),
  ...modelRates("gpt-6.2-sol", 2_000_000, 10_000_000, 100_000, null),
  ...modelRates("gpt-6.1-terra", 500_000, 2_500_000, 25_000, null),
  ...modelRates("gpt-6-luna", 50_000, 250_000, 5_000, null),
];

/**
 * The rate in force for `kind` (and `model`) on `date` (`YYYY-MM-DD`), or
 * undefined. The latest `effectiveFrom` at or before the date wins; nothing is
 * carried backwards from a date the price had not been published.
 */
export function resolveRate(
  rates: readonly Rate[],
  kind: RateKind,
  modelName: string | null,
  date: string,
): Rate | undefined {
  const wanted = isModelKind(kind) ? modelName : ANY_MODEL;
  let best: Rate | undefined;
  for (const rate of rates) {
    if (rate.kind !== kind || rate.model !== wanted) continue;
    if (rate.effectiveFrom > date) continue;
    if (best === undefined || rate.effectiveFrom > best.effectiveFrom) best = rate;
  }
  return best;
}

export function isModelKind(kind: RateKind): boolean {
  return MODEL_KINDS.includes(kind);
}
