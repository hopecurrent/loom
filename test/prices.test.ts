// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import test from "node:test";
import {
  ANY_MODEL,
  COMPUTE_KINDS,
  MODEL_KINDS,
  PRICES,
  PRICES_SOURCE,
  PRICES_SOURCE_DATE,
  PRICES_VERSION,
  RATE_KINDS,
  isModelKind,
  resolveRate,
} from "../src/prices.ts";
import type { Rate } from "../src/prices.ts";

test("every rate is a whole, non-negative number of micro-USD per unit", () => {
  for (const rate of PRICES) {
    assert.equal(
      Number.isSafeInteger(rate.microUsdPerUnit),
      true,
      `${rate.kind} ${rate.model} ${rate.microUsdPerUnit}`,
    );
    assert.ok(rate.microUsdPerUnit >= 0);
    assert.ok(["vcpu_h", "gib_h", "gb_day", "mtok"].includes(rate.unit), rate.unit);
  }
});

test("the rates are dated and versioned, so a row can say which prices priced it", () => {
  assert.match(PRICES_VERSION, /^\d{4}-\d{2}-\d{2}\.\d+$/);
  assert.match(PRICES_SOURCE_DATE, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(PRICES_SOURCE.length > 0);
  for (const rate of PRICES) assert.equal(rate.effectiveFrom, PRICES_SOURCE_DATE);
});

test("one rate per kind and model: a price change is a new row, not a second one", () => {
  const seen = new Set<string>();
  for (const rate of PRICES) {
    const key = `${rate.effectiveFrom}|${rate.kind}|${rate.model}`;
    assert.equal(seen.has(key), false, `duplicate rate ${key}`);
    seen.add(key);
  }
});

test("compute kinds carry no model; model kinds carry one", () => {
  for (const rate of PRICES) {
    assert.ok(RATE_KINDS.includes(rate.kind), rate.kind);
    if (isModelKind(rate.kind)) {
      assert.notEqual(rate.model, ANY_MODEL);
      assert.equal(rate.unit, "mtok");
    } else {
      assert.equal(rate.model, ANY_MODEL);
      assert.ok(COMPUTE_KINDS.includes(rate.kind));
    }
  }
  for (const kind of MODEL_KINDS) {
    assert.ok(PRICES.some((rate) => rate.kind === kind && rate.model === "deepseek-v4.1-flash-1017"));
  }
});

test("a model with no write rate cannot be resolved for a cache write", () => {
  // The shipped models all charge a (zero) cache-write rate. A model with none
  // is the lookup's job to refuse, so this is a literal rate set, not PRICES.
  const rates: Rate[] = [
    { effectiveFrom: PRICES_SOURCE_DATE, kind: "model_in", model: "no-write", unit: "mtok", microUsdPerUnit: 1 },
    { effectiveFrom: PRICES_SOURCE_DATE, kind: "model_out", model: "no-write", unit: "mtok", microUsdPerUnit: 1 },
    { effectiveFrom: PRICES_SOURCE_DATE, kind: "model_cached", model: "no-write", unit: "mtok", microUsdPerUnit: 1 },
  ];
  assert.equal(resolveRate(rates, "model_write", "no-write", PRICES_SOURCE_DATE), undefined);
});

test("the rate in force is the latest one at or before the date", () => {
  const earlier: Rate = {
    effectiveFrom: "2026-11-01",
    kind: "model_in",
    model: "m",
    unit: "mtok",
    microUsdPerUnit: 1_000_000,
  };
  const later: Rate = { ...earlier, effectiveFrom: "2026-12-03", microUsdPerUnit: 2_000_000 };
  const rates = [earlier, later];
  assert.equal(resolveRate(rates, "model_in", "m", "2026-11-15")?.microUsdPerUnit, 1_000_000);
  assert.equal(resolveRate(rates, "model_in", "m", "2026-12-03")?.microUsdPerUnit, 2_000_000);
  assert.equal(resolveRate(rates, "model_in", "m", "2026-10-31"), undefined);
  assert.equal(resolveRate(rates, "model_in", "other", "2026-12-03"), undefined);
});

test("compute rates ignore the model name a run passes", () => {
  const rate = resolveRate(PRICES, "container_cpu", "deepseek-v4.1-flash-1017", PRICES_SOURCE_DATE);
  assert.equal(rate?.unit, "vcpu_h");
  assert.equal(rate?.model, ANY_MODEL);
  assert.equal(resolveRate(PRICES, "container_cpu", null, PRICES_SOURCE_DATE)?.unit, "vcpu_h");
});
