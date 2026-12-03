// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The worker's preflight: three facts a worker must prove before it spends a
 * token, because each one, when it is wrong, is silent and expensive.
 *
 *  - it names its model. A worker that inherits the owner's pi default bills
 *    the owner's model and runs the task on whatever they happen to use.
 *  - its auth is an api_key, not an oauth token. pi prefers the agent-dir's
 *    oauth over any env key, so an oauth worker bills the owner's account.
 *  - its key is not the owner's key. Two keys that read the same are one key.
 *
 * A pure function of the four strings below; the command line reads them from
 * disk and prints what it finds. No clock, no IO here.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface WorkerConfig {
  /** `LOOM_MODEL`, as the deployment passed it. */
  model: string | undefined;
  /** The agent-dir's `auth.json`, parsed, or undefined when absent. */
  auth: Record<string, unknown> | undefined;
  /** The provider the auth names, e.g. `openrouter`. */
  provider: string | undefined;
  /** The owner's own key for that provider, when one is known. */
  ownerKey: string | undefined;
}

/** The problems that would make a worker bill or run as the owner. */
export function workerPreflight(config: WorkerConfig): string[] {
  const problems: string[] = [];

  if (config.model === undefined || config.model.trim() === "") {
    problems.push(
      "LOOM_MODEL is required: a worker does not inherit the owner's model",
    );
  }

  if (config.auth === undefined) {
    problems.push("no worker auth: the agent-dir has no auth.json");
    return problems;
  }

  const entry = config.provider === undefined ? undefined : config.auth[config.provider];
  const record = (typeof entry === "object" && entry !== null ? entry : undefined) as
    | Record<string, unknown>
    | undefined;
  if (record === undefined) {
    problems.push(
      `no ${config.provider ?? "provider"} auth: the agent-dir's auth.json names no ${config.provider ?? "provider"}`,
    );
    return problems;
  }

  const type = record.type;
  if (type !== "api_key") {
    problems.push(
      `worker auth is ${JSON.stringify(type ?? null)}, not api_key: pi prefers an oauth token over any env key, so this worker would bill the owner's account`,
    );
  }

  const key = typeof record.key === "string" ? record.key : undefined;
  if (config.ownerKey !== undefined && key !== undefined && key === config.ownerKey) {
    problems.push("the worker key equals the owner's key: two keys that read the same are one key");
  }

  return problems;
}

/** Read a JSON file's object, or undefined when it is absent or not an object. */
function readObject(path: string | undefined): Record<string, unknown> | undefined {
  if (path === undefined || path === "") return undefined;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The owner's key for a provider, from their own auth.json. */
function ownerKeyOf(path: string | undefined, provider: string): string | undefined {
  const auth = readObject(path);
  const entry = auth?.[provider];
  const record = (typeof entry === "object" && entry !== null ? entry : undefined) as
    | Record<string, unknown>
    | undefined;
  if (record === undefined) return undefined;
  if (typeof record.access === "string" && record.access !== "") return record.access;
  if (typeof record.key === "string" && record.key !== "") return record.key;
  return undefined;
}

export interface WorkerDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  env: NodeJS.ProcessEnv;
}

/** `loom worker check`: exit 1 when a worker would bill or run as the owner. */
export function workerCommand(argv: readonly string[], deps: WorkerDeps): number {
  const [command, ...rest] = argv;
  if (command !== "check") {
    deps.err(`loom: unknown worker command "${command ?? ""}"`);
    return 2;
  }
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? "";
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[arg.slice(2)] = next;
        i += 1;
      }
    }
  }
  const agentDir = flags["agent-dir"] ?? "var/agent";
  const provider = flags["provider"] ?? "openrouter";
  const ownerAuth = flags["owner-auth"] ?? join(homedir(), ".pi", "agent", "auth.json");
  const auth = readObject(join(agentDir, "auth.json"));
  const problems = workerPreflight({
    model: deps.env.LOOM_MODEL,
    auth,
    provider,
    ownerKey: ownerKeyOf(ownerAuth, provider),
  });
  if (problems.length > 0) {
    for (const problem of problems) deps.err(`loom worker check: ${problem}`);
    return 1;
  }
  deps.out(`worker ok: model ${deps.env.LOOM_MODEL ?? ""}, ${provider} api_key distinct from the owner's`);
  return 0;
}
