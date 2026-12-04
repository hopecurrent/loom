// SPDX-License-Identifier: LicenseRef-Proprietary
// A worker runs only an allowed model, and only a model loom can price: no run
// starts on a model the deployment did not name, and no run starts on one whose
// cost no rate reaches. One case per bullet of 0050.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { workerPreflight } from "../src/worker.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const ALLOWED = "deepseek/deepseek-v4.1-flash-1017,deepseek/deepseek-v4-pro";

const OWNER = "sk-or-v1-owner0000000000000000000000000000000000000000000000000000000";
const WORKER = "sk-or-v1-worker000000000000000000000000000000000000000000000000000000";

function config(overrides: Record<string, unknown> = {}) {
  return {
    model: "deepseek/deepseek-v4.1-flash-1017",
    modelsAllowed: ALLOWED,
    provider: "openrouter",
    auth: { openrouter: { type: "api_key", key: WORKER } },
    ownerKey: OWNER,
    dayCapUsd: "25.00",
    runCapUsd: "0.50",
    ...overrides,
  } as Parameters<typeof workerPreflight>[0];
}

/** An agent-dir whose auth.json is the worker's own api_key, and its owner's. */
function agentDir(): { dir: string; ownerAuth: string } {
  const dir = mkdtempSync(join(tmpdir(), "loom-allowed-"));
  writeFileSync(join(dir, "auth.json"), JSON.stringify({ openrouter: { type: "api_key", key: WORKER } }));
  const ownerAuth = join(dir, "owner-auth.json");
  writeFileSync(ownerAuth, JSON.stringify({ openrouter: { type: "oauth", access: OWNER } }));
  return { dir, ownerAuth };
}

/** Run `loom worker check`, with the environment a deployment would give it. */
function check(dir: string, ownerAuth: string, env: NodeJS.ProcessEnv) {
  return spawnSync(
    "node",
    ["src/main.ts", "worker", "check", `--agent-dir=${dir}`, `--owner-auth=${ownerAuth}`],
    { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" },
  );
}

test("an unset LOOM_MODELS_ALLOWED refuses the worker: exit 2, and the variable is named", () => {
  const { dir } = agentDir();
  try {
    const env: NodeJS.ProcessEnv = {
      LOOM_MODEL: "deepseek/deepseek-v4.1-flash-1017",
      LOOM_DAY_CAP_USD: "25.00",
      LOOM_RUN_CAP_USD: "0.50",
    };
    delete env.LOOM_MODELS_ALLOWED;
    // The shell a worker starts from refuses first.
    const shim = spawnSync("bin/loom-worker", [], { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" });
    assert.equal(shim.status, 2, shim.stderr);
    assert.match(shim.stderr, /LOOM_MODELS_ALLOWED/);
    // And the command line the shim calls agrees.
    const problem = workerPreflight(config({ modelsAllowed: undefined }));
    assert.equal(problem.length, 1);
    assert.match(problem[0] ?? "", /LOOM_MODELS_ALLOWED is required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a model outside LOOM_MODELS_ALLOWED is refused by loom worker check", () => {
  const { dir, ownerAuth } = agentDir();
  try {
    const env = {
      LOOM_MODEL: "openai/gpt-5",
      LOOM_MODELS_ALLOWED: ALLOWED,
      LOOM_DAY_CAP_USD: "25.00",
      LOOM_RUN_CAP_USD: "0.50",
    };
    const result = check(dir, ownerAuth, env);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /not in LOOM_MODELS_ALLOWED/);
    // The model that is in the list passes, so the refusal is the list's.
    assert.equal(check(dir, ownerAuth, { ...env, LOOM_MODEL: "deepseek/deepseek-v4-pro" }).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a model with no rate in the rates table is refused by loom worker check", () => {
  const { dir, ownerAuth } = agentDir();
  try {
    // Allowed by the deployment, and unpriced: a model loom cannot price cannot
    // have a cap, so it does not run.
    const env = {
      LOOM_MODEL: "someprovider/unpriced-model",
      LOOM_MODELS_ALLOWED: `${ALLOWED},someprovider/unpriced-model`,
      LOOM_DAY_CAP_USD: "25.00",
      LOOM_RUN_CAP_USD: "0.50",
    };
    const result = check(dir, ownerAuth, env);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /no rate/);
    assert.match(result.stderr, /cannot have a cap/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("README names LOOM_MODELS_ALLOWED", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.match(readme, /LOOM_MODELS_ALLOWED/);
});
