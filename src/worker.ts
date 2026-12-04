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
 *  - its model is one the deployment allows and loom can price. A model
 *    outside `LOOM_MODELS_ALLOWED`, or one with no rate in the rates table,
 *    cannot be capped, so it is refused before the first token.
 *  - it has a day cap, and a run cap. `LOOM_DAY_CAP_USD` is the most all runs
 *    may cost in one UTC day, and `LOOM_RUN_CAP_USD` the most one run may cost.
 *    A worker with neither spends the month's credits in an afternoon, which is
 *    what happened on 3 Dec.
 *
 * The rules here are pure functions of the strings and the clock handed to
 * them; the command line reads the environment and the ledger and prints what
 * it finds.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MICRO_PER_USD } from "./cost.ts";
import { DEFAULT_DB, Ledger } from "./ledger.ts";
import { MODEL_KINDS, PRICES, PRICES_SOURCE_DATE, resolveRate } from "./prices.ts";

export interface WorkerConfig {
  /** `LOOM_MODEL`, as the deployment passed it. */
  model: string | undefined;
  /** `LOOM_MODELS_ALLOWED`, as written: comma-separated, or undefined when unset. */
  modelsAllowed: string | undefined;
  /** The agent-dir's `auth.json`, parsed, or undefined when absent. */
  auth: Record<string, unknown> | undefined;
  /** The provider the auth names, e.g. `openrouter`. */
  provider: string | undefined;
  /** The owner's own key for that provider, when one is known. */
  ownerKey: string | undefined;
  /** `LOOM_DAY_CAP_USD`, as written, or undefined when unset. */
  dayCapUsd?: string | undefined;
  /** `LOOM_RUN_CAP_USD`, as written, or undefined when unset. */
  runCapUsd?: string | undefined;
}

/** The problems that would make a worker bill or run as the owner. */
export function workerPreflight(config: WorkerConfig): string[] {
  const problems: string[] = [];

  // A worker with no day cap is the fault of 3 Dec: it spends until the
  // credits run out. It is read here, before the first token, like the rest.
  if (parseDayCap(config.dayCapUsd) === undefined) {
    problems.push(
      config.dayCapUsd === undefined || config.dayCapUsd.trim() === ""
        ? "LOOM_DAY_CAP_USD is required: the most all runs may cost in one UTC day"
        : `LOOM_DAY_CAP_USD must be dollars with at most 6 decimals, got ${JSON.stringify(config.dayCapUsd)}`,
    );
  }

  // The day's cap holds every run together; the run's cap holds one run. A day
  // of capped runs is still a day of runs that each spend to their cap, and one
  // run on 3 Dec spent $0.49 in ten minutes and had not finished.
  if (parseRunCap(config.runCapUsd) === undefined) {
    problems.push(
      config.runCapUsd === undefined || config.runCapUsd.trim() === ""
        ? "LOOM_RUN_CAP_USD is required: the most one run may cost"
        : `LOOM_RUN_CAP_USD must be dollars with at most 6 decimals, got ${JSON.stringify(config.runCapUsd)}`,
    );
  }

  const allowed = parseModelsAllowed(config.modelsAllowed);
  if (allowed.length === 0) {
    problems.push(
      "LOOM_MODELS_ALLOWED is required: a comma-separated list of the models a worker may run",
    );
  }

  const model = config.model?.trim() ?? "";
  if (model === "") {
    problems.push(
      "LOOM_MODEL is required: a worker does not inherit the owner's model",
    );
  } else {
    // The agent leaves out the provider prefix (`deepseek-v4.1-flash-1017`),
    // and so does the rates table; the list may name either form.
    const bare = model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model;
    // With no list there is nothing to be outside of; the missing list above is
    // the problem, and saying both would be one fault twice.
    if (allowed.length > 0 && !allowed.includes(model) && !allowed.includes(bare)) {
      problems.push(
        `model ${model} is not in LOOM_MODELS_ALLOWED (${allowed.join(", ")}): a worker runs only the models the deployment allows`,
      );
    }
    const unpriced = MODEL_KINDS.filter(
      (kind) => resolveRate(PRICES, kind, bare, PRICES_SOURCE_DATE) === undefined,
    );
    if (unpriced.length > 0) {
      problems.push(
        `model ${model} has no rate for ${unpriced.join(", ")} in the rates table: a model loom cannot price cannot have a cap`,
      );
    }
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

/**
 * A cap in dollars, as integer micro-USD. `undefined` when it is not a cap:
 * unset, blank, negative, or not a plain decimal. The digits are read as
 * digits, so a cap of 25.00 is 25000000 micros and never 24999999.99.
 */
export function parseDayCap(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (match === null) return undefined;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(6, "0"));
  const micros = whole * MICRO_PER_USD + fraction;
  return Number.isSafeInteger(micros) ? micros : undefined;
}

/**
 * A run's cap in dollars, as integer micro-USD. The same reading as a day's:
 * unset, blank, or not a plain decimal of at most 6 places is not a cap. A run's
 * cap is read by the deployment here, before a token, and by the runner at each
 * hold (`runCapFromEnvironment`, `src/runner.ts`).
 */
export function parseRunCap(value: string | undefined): number | undefined {
  return parseDayCap(value);
}

/**
 * Whether a day's spend has reached its cap. Inclusive: at the cap the fleet
 * may already be over it next minute, so a worker at the cap claims nothing.
 * This is the same comparison `decide` makes before it enqueues
 * (`src/core/decide.ts`, `mayStart`): a worker at the cap and the tick at the
 * cap must stop at the same dollar, or one would start what the other refuses.
 */
export function dayCapReached(spentMicroUsd: number, capMicroUsd: number): boolean {
  return spentMicroUsd >= capMicroUsd;
}

/** The UTC day a moment belongs to, `YYYY-MM-DD`. The clock is an argument. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The first moment of the UTC day after `now`, in ms. */
export function nextUtcDay(now: number): number {
  const day = Date.parse(`${utcDay(now)}T00:00:00.000Z`);
  return day + 86_400_000;
}

/** The ids in `LOOM_MODELS_ALLOWED`, trimmed, with the blank entries dropped. */
export function parseModelsAllowed(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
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
  /** The ledger the day is summed from. Default: `var/loom.db`, read only here. */
  ledger?: Ledger;
  /** The clock. Default: the real one. The rules above take `now` instead. */
  now?: () => number;
}

/**
 * `loom worker check`: exit 1 when a worker would bill or run as the owner.
 * `loom worker day`: print the UTC day's spend, and exit 3 when it has reached
 * the cap, so a worker asks one question and acts on its answer.
 */
export function workerCommand(argv: readonly string[], deps: WorkerDeps): number {
  const [command, ...rest] = argv;
  if (command === "day") return dayCommand(rest, deps);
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
    modelsAllowed: deps.env.LOOM_MODELS_ALLOWED,
    auth,
    provider,
    ownerKey: ownerKeyOf(ownerAuth, provider),
    dayCapUsd: deps.env.LOOM_DAY_CAP_USD,
    runCapUsd: deps.env.LOOM_RUN_CAP_USD,
  });
  if (problems.length > 0) {
    for (const problem of problems) deps.err(`loom worker check: ${problem}`);
    return 1;
  }
  deps.out(
    `worker ok: model ${deps.env.LOOM_MODEL ?? ""}, allowed and priced, ${provider} api_key distinct from the owner's`,
  );
  return 0;
}

/**
 * `loom worker day [--db=PATH]`: the current UTC day's spend against the cap.
 * Exit 0 under the cap, exit 3 at or over it, exit 2 when the cap cannot be
 * read: a worker with no cap does not run.
 */
function dayCommand(argv: readonly string[], deps: WorkerDeps): number {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[arg.slice(2)] = next;
        i += 1;
      }
    }
  }
  const cap = parseDayCap(deps.env.LOOM_DAY_CAP_USD);
  if (cap === undefined) {
    deps.err("loom worker day: LOOM_DAY_CAP_USD is required: the most all runs may cost in one UTC day");
    return 2;
  }
  const now = (deps.now ?? Date.now)();
  const date = utcDay(now);
  const ledger = deps.ledger ?? Ledger.open(flags["db"] ?? DEFAULT_DB);
  let spent: number;
  try {
    spent = ledger.dayTotal(date).microUsd;
  } finally {
    if (deps.ledger === undefined) ledger.close();
  }
  if (dayCapReached(spent, cap)) {
    deps.out(
      `day cap reached: ${date} spent ${spent} micro-USD of ${cap} (${microsAsUsd(spent)} of ${microsAsUsd(cap)} USD)`,
    );
    return 3;
  }
  deps.out(`day ${date} spent ${microsAsUsd(spent)} of ${microsAsUsd(cap)} USD; under the cap`);
  return 0;
}

/** Micros as a plain dollar figure, for the line a person reads. */
function microsAsUsd(micros: number): string {
  const whole = Math.floor(micros / MICRO_PER_USD);
  const fraction = String(micros % MICRO_PER_USD).padStart(6, "0").replace(/0+$/, "");
  return fraction === "" ? `${whole}` : `${whole}.${fraction}`;
}
