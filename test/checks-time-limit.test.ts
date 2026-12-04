// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// A test that never ends must not take the whole run with it. Every place that
// runs `node --test` passes a per-test time limit, and `LOOM_TEST_TIMEOUT_MS`
// raises it on a slow machine.

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The lines that run the test runner, in one file, without the comments. */
function runnerLines(path: string): string[] {
  return readFileSync(join(root, path), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#"))
    .filter((line) => /\bnode\s+--test\b/.test(line));
}

test("checks runs every test with a time limit", () => {
  const lines = runnerLines("checks");
  assert.equal(lines.length, 1, `checks runs node --test once: ${lines.join(" | ")}`);
  for (const line of lines) {
    assert.match(line, /--test-timeout=/, `checks: no test time limit: ${line}`);
  }
  assert.match(readFileSync(join(root, "checks"), "utf8"), /LOOM_TEST_TIMEOUT_MS/);
});

test("the test script runs every test with a time limit", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const command = pkg.scripts.test ?? "";
  assert.match(command, /\bnode\s+--test\b/, `package.json test: not a test run: ${command}`);
  assert.match(command, /--test-timeout=/, `package.json test: no test time limit: ${command}`);
  assert.match(command, /LOOM_TEST_TIMEOUT_MS/);
  assert.equal(runnerLines("package.json").length, 1);
});
