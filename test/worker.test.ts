// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { workerPreflight } from "../src/worker.ts";

/**
 * The questions: would this worker bill the owner, run as the owner, or run on
 * the owner's model? Each is a silent, expensive failure, so each is refused.
 */

const OWNER = "sk-or-v1-owner0000000000000000000000000000000000000000000000000000000";
const WORKER = "sk-or-v1-worker000000000000000000000000000000000000000000000000000000";

function config(overrides: Record<string, unknown> = {}) {
  return {
    model: "deepseek/deepseek-v4.1-flash-1017",
    modelsAllowed: "deepseek/deepseek-v4.1-flash-1017",
    provider: "openrouter",
    auth: { openrouter: { type: "api_key", key: WORKER } },
    ownerKey: OWNER,
    dayCapUsd: "25.00",
    runCapUsd: "0.50",
    ...overrides,
  } as Parameters<typeof workerPreflight>[0];
}

test("a worker that names its model and carries its own api key is clean", () => {
  assert.deepEqual(workerPreflight(config()), []);
});

test("no model is refused: a worker does not inherit the owner's model", () => {
  const problems = workerPreflight(config({ model: undefined }));
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /LOOM_MODEL/);
});

test("an empty model is refused, not treated as unset-but-fine", () => {
  assert.equal(workerPreflight(config({ model: "   " })).length, 1);
});

test("oauth auth is refused: it bills the owner's account over any env key", () => {
  const problems = workerPreflight(
    config({ auth: { openrouter: { type: "oauth", access: WORKER } } }),
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /oauth/);
});

test("the owner's own key is refused: two keys that read the same are one key", () => {
  const problems = workerPreflight(config({ auth: { openrouter: { type: "api_key", key: OWNER } } }));
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /equals the owner/);
});

test("missing auth is refused", () => {
  assert.match(workerPreflight(config({ auth: undefined }))[0] ?? "", /no worker auth/);
});

test("auth that names no provider is refused", () => {
  assert.match(workerPreflight(config({ auth: {} }))[0] ?? "", /no openrouter auth/);
});

test("loom worker check fails on oauth and passes on an api_key", () => {
  // The command line is the guard the harness calls before it spends a token.
  const dir = mkdtempSync(join(tmpdir(), "loom-worker-"));
  try {
    const lint = (content: string): number => {
      writeFileSync(join(dir, "auth.json"), content);
      return runCheck(dir);
    };
    // oauth: refused.
    assert.equal(lint(JSON.stringify({ openrouter: { type: "oauth", access: WORKER } })), 1);
    // owner key: refused.
    assert.equal(lint(JSON.stringify({ openrouter: { type: "api_key", key: OWNER } })), 1);
    // worker key: accepted.
    assert.equal(lint(JSON.stringify({ openrouter: { type: "api_key", key: WORKER } })), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Run `loom worker check` against a temp agent-dir, with the owner's key supplied. */
function runCheck(agentDir: string): number {
  const ownerAuth = join(agentDir, "owner-auth.json");
  writeFileSync(ownerAuth, JSON.stringify({ openrouter: { type: "oauth", access: OWNER } }));
  try {
    execFileSync("node", [
      "src/main.ts",
      "worker",
      "check",
      `--agent-dir=${agentDir}`,
      `--owner-auth=${ownerAuth}`,
    ], {
      cwd: join(import.meta.dirname, ".."),
      env: {
        ...process.env,
        LOOM_MODEL: "deepseek/deepseek-v4.1-flash-1017",
        LOOM_MODELS_ALLOWED: "deepseek/deepseek-v4.1-flash-1017",
        LOOM_DAY_CAP_USD: "25.00",
        LOOM_RUN_CAP_USD: "0.50",
      },
      stdio: "pipe",
    });
    return 0;
  } catch (error) {
    const status = (error as { status?: number }).status;
    return status ?? 1;
  }
}
