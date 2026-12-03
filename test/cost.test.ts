// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import test from "node:test";
import {
  CostError,
  MICRO_PER_USD,
  estimate,
  formatMicros,
  parseMonth,
  parseStamp,
  parseVcpu,
} from "../src/cost.ts";
import type { Measured, RateLookup } from "../src/cost.ts";
import { PRICES, PRICES_SOURCE_DATE, resolveRate } from "../src/prices.ts";
import type { Rate, RateKind } from "../src/prices.ts";

const ON = PRICES_SOURCE_DATE;
const shipped: RateLookup = (kind, model) => resolveRate(PRICES, kind, model, ON);

function measured(over: Partial<Measured> = {}): Measured {
  return {
    sandboxMs: 0,
    cpuMs: null,
    vcpuMilli: 0,
    mib: 0,
    diskMb: 0,
    model: null,
    tokensIn: 0,
    tokensOut: 0,
    tokensCached: 0,
    tokensCacheWrite: 0,
    ...over,
  };
}

/** A lookup that prices every kind at 1 micro-USD per unit, for exact arithmetic. */
const onePerUnit: RateLookup = (kind: RateKind) => ({
  effectiveFrom: PRICES_SOURCE_DATE,
  kind,
  model: "*",
  unit: "mtok",
  microUsdPerUnit: 1,
});

test("a run on a laptop costs its tokens and nothing for compute", () => {
  const { microUsd, cpuBasis } = estimate(
    measured({ model: "deepseek-v4.1-flash-1017", tokensIn: 1_000_000, tokensOut: 100_000, tokensCached: 2_000_000 }),
    shipped,
  );
  // 1M input at $0.02/M + 100k output at $0.20/M + 2M cached at $0.001/M.
  assert.equal(microUsd, 20_000 + 20_000 + 2_000);
  assert.equal(cpuBasis, "wall");
});

test("compute is priced from provisioned shape and the wall clock", () => {
  const m = measured({ sandboxMs: 1_800_000, vcpuMilli: 2000, mib: 4096 });
  const { microUsd, cpuBasis } = estimate(m, shipped);
  // 2 vCPU × 0.5 h × 50,400 micros/vCPU-h = 50,400; 4 GiB × 0.5 h × 16,200 = 32,400.
  assert.equal(microUsd, 50_400 + 32_400);
  assert.equal(cpuBasis, "wall", "no cpu_ms means the row says estimate");
});

test("reported cpu seconds are used when the platform reports them", () => {
  const { microUsd, cpuBasis } = estimate(
    measured({ sandboxMs: 600_000, cpuMs: 240_000, vcpuMilli: 1000, mib: 2048 }),
    shipped,
  );
  // 240,000 ms of CPU at 1 vCPU = 3,360; memory follows the wall clock: 2 GiB × 1/6 h = 5,400.
  assert.equal(microUsd, 3_360 + 5_400);
  assert.equal(cpuBasis, "reported");
});

test("rounding happens once, at the row, not per component", () => {
  // Three components of exactly half a micro each. Rounded one by one that is
  // 1 + 1 + 1 = 3 micros; the exact sum is 1.5, which is 2.
  const halves = estimate(
    measured({ sandboxMs: 1_800_000, cpuMs: 1_800_000, vcpuMilli: 1000, mib: 1024, diskMb: 24_000 }),
    onePerUnit,
  );
  assert.equal(halves.microUsd, 2);

  // 0.333… + 0.4 = 0.733…: one micro. Rounding each first would give zero.
  const thirds = estimate(
    measured({ sandboxMs: 1_200_000, cpuMs: 1_200_000, vcpuMilli: 1000, diskMb: 28_800 }),
    onePerUnit,
  );
  assert.equal(thirds.microUsd, 1);

  // Exactly half a micro rounds up, once.
  const half = estimate(measured({ sandboxMs: 1_800_000, vcpuMilli: 1000 }), onePerUnit);
  assert.equal(half.microUsd, 1);
});

test("no quantity produces a negative or fractional micro-USD", () => {
  const ms = [0, 1, 999, 60_000, 1_800_000, 86_400_000, 1_000_000_000];
  const vcpus = [0, 1, 500, 1000, 2000, 8000, 64_000];
  const mibs = [0, 1, 512, 4096, 65_536];
  const disks = [0, 1, 1000, 10_000, 1_048_576];
  const tokens = [0, 1, 999, 1_000_000];
  let cases = 0;
  for (const sandboxMs of ms) {
    for (const vcpuMilli of vcpus) {
      for (const mib of mibs) {
        for (const diskMb of disks) {
          for (const tokensIn of tokens) {
            const m = measured({
              sandboxMs,
              cpuMs: sandboxMs === 0 ? null : Math.floor(sandboxMs / 2),
              vcpuMilli,
              mib,
              diskMb,
              model: "deepseek-v4-pro",
              tokensIn,
              tokensOut: tokensIn,
              tokensCached: tokensIn * 3,
              tokensCacheWrite: tokensIn,
            });
            if (sandboxMs === 0 && tokensIn === 0) {
              assert.throws(() => estimate(m, shipped), CostError);
              continue;
            }
            const { microUsd } = estimate(m, shipped);
            assert.equal(Number.isSafeInteger(microUsd), true, JSON.stringify(m));
            assert.ok(microUsd >= 0, JSON.stringify(m));
            cases += 1;
          }
        }
      }
    }
  }
  assert.ok(cases > 1000, `wanted a real sweep, got ${cases}`);
});

test("a negative quantity is refused, not turned into a negative cost", () => {
  assert.throws(
    () => estimate(measured({ sandboxMs: -1, vcpuMilli: 1000 }), shipped),
    /cannot be negative/,
  );
  assert.throws(
    () => estimate(measured({ model: "deepseek-v4.1-flash-1017", tokensIn: -5 }), shipped),
    /cannot be negative/,
  );
  assert.throws(
    () => estimate(measured({ sandboxMs: 1000, cpuMs: -1 }), shipped),
    /cannot be negative/,
  );
});

test("a fractional quantity is refused, not rounded", () => {
  assert.throws(
    () => estimate(measured({ sandboxMs: 1500.5, vcpuMilli: 1000 }), shipped),
    /whole number/,
  );
  assert.throws(
    () => estimate(measured({ model: "deepseek-v4.1-flash-1017", tokensIn: 0.5 }), shipped),
    /whole number/,
  );
});

test("a run with no rate for its kind is refused, not guessed", () => {
  assert.throws(
    () => estimate(measured({ model: "no-such-model", tokensIn: 1000 }), shipped),
    /no rate for model_in/,
  );
  assert.throws(() => estimate(measured({ sandboxMs: 1000, vcpuMilli: 1000 }), () => undefined), /no rate for container_cpu/);
  // A model with no cache-write rate: a cache write on it cannot be priced.
  const noWrite: RateLookup = (kind, model) =>
    kind === "model_write"
      ? undefined
      : { effectiveFrom: PRICES_SOURCE_DATE, kind, model: model ?? "*", unit: "mtok", microUsdPerUnit: 1 };
  assert.throws(
    () => estimate(measured({ model: "no-write", tokensIn: 1000, tokensCacheWrite: 10 }), noWrite),
    /no rate for model_write/,
  );
  // A rate that is not whole micros is a broken price file, not a roundable cost.
  const fractional: RateLookup = () => ({
    effectiveFrom: PRICES_SOURCE_DATE,
    kind: "model_in",
    model: "m",
    unit: "mtok",
    microUsdPerUnit: 0.5,
  });
  assert.throws(() => estimate(measured({ model: "m", tokensIn: 1000 }), fractional), /whole micro-USD/);
});

test("tokens without a model are refused, and so is a run with nothing measured", () => {
  assert.throws(() => estimate(measured({ tokensIn: 10 }), shipped), /no model is named/);
  assert.throws(() => estimate(measured(), shipped), /nothing was measured/);
});

test("a rate dated after the run does not price it", () => {
  const future: Rate = {
    effectiveFrom: "2027-01-01",
    kind: "model_in",
    model: "m",
    unit: "mtok",
    microUsdPerUnit: 1,
  };
  const lookup: RateLookup = (kind, model) => resolveRate([future], kind, model, "2026-12-03");
  assert.throws(() => estimate(measured({ model: "m", tokensIn: 10 }), lookup), /no rate/);
});

test("micros format as dollars, exactly", () => {
  assert.equal(formatMicros(0), "0.000000");
  assert.equal(formatMicros(1), "0.000001");
  assert.equal(formatMicros(1_161_664), "1.161664");
  assert.equal(formatMicros(12 * MICRO_PER_USD + 5), "12.000005");
});

test("the command line is parsed by rule, not by hope", () => {
  assert.equal(parseVcpu("2"), 2000);
  assert.equal(parseVcpu("0.5"), 500);
  assert.equal(parseVcpu("1.25"), 1250);
  assert.throws(() => parseVcpu("2.0001"), CostError);
  assert.throws(() => parseVcpu("-1"), CostError);
  assert.equal(parseMonth("2026-12"), "2026-12");
  assert.throws(() => parseMonth("2026-13"), CostError);
  assert.throws(() => parseMonth("december"), CostError);
  assert.equal(parseStamp("--started", "2026-12-03T09:00:00Z"), "2026-12-03T09:00:00Z");
  assert.throws(() => parseStamp("--started", "2026-12-03T09:00:00+02:00"), CostError);
  assert.throws(() => parseStamp("--started", "2026-12-03"), CostError);
});
