// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { formatUsd, oneLine, shellQuote } from "../src/weaver.ts";

/**
 * What is left of the weaver: the money, one line of text, one shell word, and
 * the file the thread record opens. The batch verbs are gone; `loom weaver
 * tick` is the only verb, and `src/tick.ts` answers it.
 */

const LOOM = resolve(import.meta.dirname, "..", "bin", "loom");

/** Run `loom` in a temp directory, so no record of the checkout is touched. */
function loom(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const cwd = mkdtempSync(join(tmpdir(), "loom-weaver-"));
  try {
    const ran = spawnSync(LOOM, args, { cwd, encoding: "utf8" });
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("the money is four places, with no float in it", () => {
  assert.equal(formatUsd(0), "$0.0000");
  assert.equal(formatUsd(628_782), "$0.6288");
  assert.equal(formatUsd(12_345_600), "$12.3456");
});

test("a reason is one line, and a long one is cut", () => {
  assert.equal(oneLine("  a\n b\tc  "), "a b c");
  const long = "x".repeat(300);
  const cut = oneLine(long);
  assert.equal(cut.length, 160);
  assert.ok(cut.endsWith("…"));
});

test("a value becomes one shell word, whatever it holds", () => {
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
});

test("weaver start has left: the usage is printed and the exit is 2", () => {
  const ran = loom("weaver", "start");
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /usage: loom weaver tick/);
});

test("weaver show has left the same way", () => {
  const ran = loom("weaver", "show", "s1");
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /usage: loom weaver tick/);
});

test("weaver tick is still answered, and a missing --repo is a refusal", () => {
  const ran = loom("weaver", "tick");
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /usage: loom weaver tick/);
});
