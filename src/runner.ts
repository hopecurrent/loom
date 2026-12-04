// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The runner: one job, one worktree, one log.
 *
 * The runner is the only code that spawns an agent. It claims a job, prepares a
 * worktree from the job's base, runs `AGENT_CMD` in it with an allowlisted
 * environment, captures stdout and stderr in `var/log/<id>.log`, and reports the
 * exit code as the outcome. A timeout kills the child's whole process group.
 *
 * A run also has a price: `LOOM_RUN_CAP_USD` is the most one run may cost, and
 * at each hold the runner prices what the run has reported so far. Over the cap
 * the agent is stopped with the same two-step stop, and the run fails for the
 * reason `over-budget`.
 *
 * This file also holds the local adapter: it decides how to run the agent, so it
 * is the only place that knows what the child's command line, environment, log
 * and usage report look like. The use case above it receives an `AgentResult`
 * and records what it says. Loom never learns what the harness is
 * (`design/needs.md`).
 *
 * The runner records; it does not judge. A zero exit is `succeeded` because the
 * agent said so, not because the work is good. The gate decides that later.
 */

import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "./args.ts";
import { DEFAULT_TTL_MS } from "./core/index.ts";
import type { Job, JobCandidate, Lease } from "./core/index.ts";
import { DEFAULT_FIX_DB, failureFromLand, failureFromRun, FixDb, onFailure } from "./fix.ts";
import type { Failure, FixResult } from "./fix.ts";
import type { LandResult } from "./land.ts";
import { CostError, estimate } from "./cost.ts";
import type { Measured } from "./cost.ts";
import { Ledger } from "./ledger.ts";
import type { Project, RunKind } from "./ledger.ts";
import { PRICES, resolveRate } from "./prices.ts";
import type { Rate, RateKind } from "./prices.ts";
import { DEFAULT_DB, Store } from "./store.ts";
import type { Jobs } from "./store.ts";
import { parseDayCap, parseModelsAllowed } from "./worker.ts";

/** One worktree per run, named by job id. */
export const DEFAULT_WORKTREES_DIR = "var/worktrees";

/** One log per run, named by job id. */
export const DEFAULT_LOG_DIR = "var/log";

/**
 * One home per run, named by job id, created empty and holding no keys (0020).
 * There is no shared home: a home that survives would carry one run's state into
 * the next, and the point of a run is that nothing does.
 */
export const DEFAULT_HOME_DIR = "var/homes";

/**
 * Who a run's commits are by. An empty home leaves git with no identity, and git
 * then invents one from the OS account: the machine's owner, its hostname, and an
 * address built from both. Those are publication terms on this desk. The
 * deployment names an identity in `LOOM_GIT_IDENTITY` ("Name <email>"), and the
 * default names a machine, not a person.
 */
export const DEFAULT_GIT_IDENTITY = "loom <loom@localhost>";

/**
 * Where the local adapter keeps the report it asks the child for: beside the
 * logs, named by job id. This convention belongs to this adapter. Another
 * adapter supplies `AgentResult.usage` its own way, and nothing above the
 * adapter knows a file exists.
 */
export const DEFAULT_USAGE_DIR = "var/usage";

/** A run that has not finished by now is stopped, process group and all. */
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;

/**
 * How long a stopped agent has to clean up before `SIGKILL`. A stop is a
 * `SIGTERM` to the process group first: an agent that is told it is over can
 * commit nothing, drop its locks and exit, where `SIGKILL` leaves the worktree
 * to the next attempt's `rm -rf`.
 */
export const DEFAULT_STOP_GRACE_MS = 10_000;

/**
 * How often the run's cap prices what the agent has reported, when there is no
 * hold to give an interval: a few times a second, so a reply's overshoot is
 * small and pricing the file is not itself the work.
 */
export const DEFAULT_CAP_POLL_MS = 300;

/**
 * The environment a child may inherit. Nothing else leaves the parent.
 *
 * `AGENT_CMD` is intentionally absent: the runner reads it to choose the child,
 * the child does not need to know it. Provider keys are supplied by the
 * deployment's allowlist, not by copying the whole environment.
 *
 * `HOME`, `USER` and `LOGNAME` are absent too: the real home holds `~/.ssh` and
 * `~/.git-credentials`, and a run must not hold a credential for the remote.
 * The child gets a home of the runner's making instead (see `agentEnvironment`).
 */
export const AGENT_ENV_ALLOWLIST = [
  "PATH",
  "SHELL",
  "TERM",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
] as const;

/** A refusal a person can act on. The command exits non-zero. */
export class RunnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunnerError";
  }
}

/**
 * A refusal the deployment caused: a setting that names nothing, or names it in
 * a form that cannot be read. The run records it with the reason
 * `configuration`, and the fix loop leaves it alone: another agent cannot fix a
 * typo in the environment. The message names the setting and the value read.
 */
export class ConfigurationError extends RunnerError {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

/**
 * Why a run failed, when the reason is not the agent's work. `configuration` is
 * a setting that names nothing; `over-budget` is a run that passed
 * `LOOM_RUN_CAP_USD`, which no attempt by the same agent settles.
 */
export type FailureReason = "configuration" | "over-budget";

export interface AgentResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** `true` when the store refused a hold: the fence went stale, so custody moved. */
  stopped: boolean;
  /** How the agent was stopped, when it was: `SIGTERM` reached it, or `SIGKILL` followed. */
  stopSignal: "SIGTERM" | "SIGKILL" | null;
  /** `true` when the run's own cap stopped it: it passed `LOOM_RUN_CAP_USD`. */
  overBudget?: boolean;
  elapsedMs: number;
  /** What the agent reported it used, when it reported. The adapter reads it. */
  usage?: Usage;
  /** Whatever the adapter could not use, for the log. */
  usageNotes?: string[];
}

export interface PreparedWorktree {
  /** The checkout, under `var/worktrees/<id>`. */
  path: string;
  /** The branch the agent works on, `job/<id>`. */
  branch: string;
  /** The repository the worktree came from. */
  repo: string;
}

export interface RunOutcome extends AgentResult {
  jobId: string;
  outcome: "succeeded" | "failed";
  worktree: string;
  branch: string;
  /**
   * The branch and head a green result offered the gate, or `null` when the run
   * did not go green. It is what the runner recorded, so a caller reads the same
   * commit the store holds.
   */
  candidate: JobCandidate | null;
  logPath: string;
  ledgerRunId: string | null;
  ledgerError: string | null;
  /**
   * `configuration` when the deployment, not the work, caused the failure; the
   * log names the setting and the value. `null` for work and for success.
   */
  reason: FailureReason | null;
  /** `true` when the store accepted the result, `false` when the fence was stale. */
  finished: boolean | null;
  error: string | null;
  startedAt: number;
  endedAt: number;
}

/** The part of the store a run needs: custody, the job, and the report. */
export interface RunnerJobs extends Jobs {
  job(id: string): Promise<Job | undefined>;
}

export interface PrepareOptions {
  cwd?: string;
  worktreesDir?: string;
  repoPath?: string;
  logPath?: string;
}

export interface AgentOptions {
  /** The command `AGENT_CMD` names. Run through `/bin/sh -c`-style spawn. */
  command: string;
  worktree: string;
  task: string;
  logPath: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** How long a stopped agent has before `SIGKILL`, in ms. */
  stopGraceMs?: number;
  /** The most the run may cost, in micro-USD. Over it the run is stopped. */
  capMicroUsd?: number;
  /** How often the cap prices the usage file, in ms. The hold interval. */
  capEveryMs?: number;
  /**
   * Aborting it stops the agent with the two-step kill, as the timeout does.
   * The runner's own signal: the caller does not learn the reason here.
   */
  stop?: AbortSignal;
  now?: () => number;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  ttlMs?: number;
  /** How long a stopped agent has before `SIGKILL`, in ms. Default: the environment, then 10 s. */
  stopGraceMs?: number;
  /** The most one run may cost, in micro-USD. Default: `LOOM_RUN_CAP_USD`; `0` stops nothing. */
  capMicroUsd?: number;
  project?: Project;
  sessionId?: string | null;
  kind?: RunKind;
  now?: () => number;
  jobs?: RunnerJobs;
  ledger?: Ledger;
  worktreesDir?: string;
  repoPath?: string;
}

export interface RunnerDeps {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
  jobs?: Store;
}

/** Variables that carry or point at a credential. The child never has them. */
const CREDENTIAL_VARIABLES = [
  "SSH_AUTH_SOCK",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "GIT_SSH_COMMAND",
] as const;

/**
 * Build the child's environment from the allowlist, then add the facts the
 * runner knows and the child needs. A variable not in either set is dropped.
 *
 * The credential rules are applied last, so `extra` cannot undo them: `HOME` is
 * `home` (a directory the caller made, empty), git reads no global or system
 * config, and the variables that name an agent socket or a password helper are
 * absent. With no `home` the child gets a fresh empty directory under the
 * system temporary directory.
 */
export function agentEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string> = {},
  home: string = mkdtempSync(join(tmpdir(), "loom-home-")),
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of AGENT_ENV_ALLOWLIST) {
    const value = source[name];
    if (typeof value === "string" && value !== "") env[name] = value;
  }
  env.PATH ??= "/usr/local/bin:/usr/bin:/bin";
  for (const [name, value] of Object.entries(extra)) env[name] = value;
  env.HOME = home;
  // A home that carries a `.gitconfig` was provisioned by the deployment, and it
  // is the only configuration the child reads. An empty home reads none.
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_SYSTEM = "/dev/null";
  env.GIT_TERMINAL_PROMPT = "0";
  for (const name of CREDENTIAL_VARIABLES) delete env[name];
  return env;
}

/** The timeout in force, from the environment or the built-in default. */
export function timeoutFromEnvironment(env: NodeJS.ProcessEnv = process.env): number {
  const name = env.LOOM_RUN_TIMEOUT_MS !== undefined ? "LOOM_RUN_TIMEOUT_MS" : "AGENT_TIMEOUT_MS";
  const raw = env[name];
  if (raw === undefined) return DEFAULT_TIMEOUT_MS;
  if (!/^\d+$/.test(raw)) {
    throw new ConfigurationError(`${name} must be a whole number of ms, got "${raw}"`);
  }
  const ms = Number(raw);
  if (!Number.isSafeInteger(ms)) {
    throw new ConfigurationError(`${name} is out of range: "${raw}"`);
  }
  return ms;
}

/** How long a stopped agent has before it is killed, from the environment. */
export function stopGraceFromEnvironment(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LOOM_STOP_GRACE_MS;
  if (raw === undefined) return DEFAULT_STOP_GRACE_MS;
  if (!/^\d+$/.test(raw)) {
    throw new ConfigurationError(`LOOM_STOP_GRACE_MS must be a whole number of ms, got "${raw}"`);
  }
  const ms = Number(raw);
  if (!Number.isSafeInteger(ms)) {
    throw new ConfigurationError(`LOOM_STOP_GRACE_MS is out of range: "${raw}"`);
  }
  return ms;
}

/** What a child reported: the model it named and the sum of its four counts. */
export interface Usage {
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  tokensCacheWrite: number;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

/**
 * Sum a usage file: one JSON object per line, `{"model", "input", "output",
 * "cacheRead", "cacheWrite"}`. `undefined` when the file is absent or holds no
 * usable line. The model is the first one named. A line that is not usable is
 * skipped and reported in `notes`; nothing is estimated in its place.
 */
export function readUsage(path: string): { usage: Usage | undefined; notes: string[] } {
  const notes: string[] = [];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { usage: undefined, notes };
  }
  const usage: Usage = {
    model: null,
    tokensIn: 0,
    tokensOut: 0,
    tokensCached: 0,
    tokensCacheWrite: 0,
  };
  let lines = 0;
  let number = 0;
  for (const raw of text.split("\n")) {
    number += 1;
    const line = raw.trim();
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      notes.push(`loom: usage: line ${number} is not JSON; skipped`);
      continue;
    }
    const entry = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<
      string,
      unknown
    >;
    const input = count(entry.input);
    const output = count(entry.output);
    const cacheRead = count(entry.cacheRead);
    const cacheWrite = count(entry.cacheWrite);
    if (
      input === undefined ||
      output === undefined ||
      cacheRead === undefined ||
      cacheWrite === undefined ||
      (typeof entry.model !== "string" && entry.model !== undefined)
    ) {
      notes.push(`loom: usage: line ${number} lacks whole-number counts; skipped`);
      continue;
    }
    const model = typeof entry.model === "string" && entry.model.trim() !== ""
      ? entry.model.trim()
      : null;
    if (model !== null) {
      if (usage.model === null) usage.model = model;
      else if (usage.model !== model) {
        notes.push(`loom: usage: line ${number} names ${model}; the row names ${usage.model}`);
      }
    }
    usage.tokensIn += input;
    usage.tokensOut += output;
    usage.tokensCached += cacheRead;
    usage.tokensCacheWrite += cacheWrite;
    lines += 1;
  }
  return { usage: lines === 0 ? undefined : usage, notes };
}

/** The rates a spend is priced at: a kind and a model in, a rate or nothing out. */
export type Rates = (kind: RateKind, model: string | null) => Rate | undefined;

/**
 * What the run has spent so far, in micro-USD, from what it has reported. This
 * is the same price the ledger writes for the run's one row: the tokens at the
 * rates table's token rates, and no compute, because a run on the desk has no
 * provisioned shape. `undefined` when nothing has been reported yet, or when a
 * model that has spent tokens has no rate: loom never estimates a price.
 *
 * `rates` is the ledger's own lookup, so a cap read while the run goes on and
 * the row written when it ends are priced by one table. With none, the shipped
 * rates on the run's own date.
 */
export function runCostMicros(
  usage: Usage | undefined,
  rates?: Rates,
  date: string = new Date().toISOString().slice(0, 10),
): number | undefined {
  if (usage === undefined) return undefined;
  if (usage.tokensIn + usage.tokensOut + usage.tokensCached + usage.tokensCacheWrite === 0) {
    return undefined;
  }
  const measured: Measured = {
    sandboxMs: 0,
    cpuMs: null,
    vcpuMilli: 0,
    mib: 0,
    diskMb: 0,
    model: usage.model,
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    tokensCached: usage.tokensCached,
    tokensCacheWrite: usage.tokensCacheWrite,
  };
  try {
    return estimate(measured, rates ?? ((kind, model) => resolveRate(PRICES, kind, model, date)))
      .microUsd;
  } catch (caught) {
    // A model with no rate is a configuration fault the run's own row reports.
    // It is not a spend this clock can see, so it is not a reason to stop.
    if (caught instanceof CostError) return undefined;
    throw caught;
  }
}

/**
 * The most one run may cost, in micro-USD, from `LOOM_RUN_CAP_USD`. Dollars and
 * whole micros are the same scale, so `parseDayCap` reads both: a run cap of
 * `0.50` is 500000, and a worker's day cap of `25.00` is 25000000.
 */
export function runCapFromEnvironment(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LOOM_RUN_CAP_USD;
  if (raw === undefined) return 0;
  const cap = parseDayCap(raw);
  if (cap === undefined) {
    throw new ConfigurationError(
      `LOOM_RUN_CAP_USD must be dollars with at most 6 decimals, got "${raw}"`,
    );
  }
  return cap;
}

/**
 * A model id as the rates table and `AGENT_CMD` write it: the agent leaves out
 * the provider prefix (`deepseek-v4.1-flash-1017`), and a job may name either
 * form. Two ids that name one model compare equal.
 */
export function bareModel(id: string): string {
  const trimmed = id.trim();
  return trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
}

/**
 * Why a job's model may not run on this worker, or `null` when it may. A job
 * that names no model runs `LOOM_MODEL`, which the worker's own preflight has
 * already checked. A job that names one must be inside `LOOM_MODELS_ALLOWED`:
 * the deployment states what a worker may run, and a job is a caller's word,
 * so a model outside the list is refused before the run spends a token.
 */
export function modelRefusal(job: Model, modelsAllowed: string | undefined): string | null {
  const model = (job.model ?? "").trim();
  if (model === "") return null;
  const allowed = parseModelsAllowed(modelsAllowed);
  if (allowed.length === 0) {
    return `LOOM_MODELS_ALLOWED is required: a job that names a model runs only the models the deployment allows`;
  }
  const bare = bareModel(model);
  const permitted = allowed.some((entry) => entry === model || bareModel(entry) === bare);
  return permitted
    ? null
    : `model ${model} is not in LOOM_MODELS_ALLOWED (${allowed.join(", ")}): a job runs only the models the deployment allows`;
}

/** The part of a job `modelRefusal` reads. */
interface Model {
  model: string | null;
}

/**
 * Whether a run's spend has passed its cap. Inclusive, as the day's cap is: at
 * the cap the next dollar is already committed, so a run at its cap stops.
 */
export function runCapPassed(spentMicroUsd: number, capMicroUsd: number): boolean {
  return spentMicroUsd >= capMicroUsd;
}

function appendLog(path: string, line: string): void {
  appendFileSync(path, line.endsWith("\n") ? line : `${line}\n`, "utf8");
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The repository a job names. An absolute path is used as given; a name is
 * tried against the checkout and the conventional `var/repos` holding area.
 */
export function resolveRepo(repo: string, cwd: string = process.cwd()): string {
  const candidates: string[] = [];
  if (isAbsolute(repo)) {
    candidates.push(repo);
  } else {
    candidates.push(resolve(cwd, repo));
    candidates.push(resolve(cwd, "var/repos", `${repo}.git`));
    candidates.push(resolve(cwd, "var/repos", repo));
    candidates.push(resolve(cwd, `${repo}.git`));
  }
  for (const candidate of candidates) {
    if (isDirectory(candidate)) return candidate;
  }
  throw new ConfigurationError(
    `repo "${repo}" resolves to no repository: it is not a directory; looked in ${candidates.join(", ")}`,
  );
}

function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // The job names its repository; a caller's GIT_DIR must not override it.
  for (const name of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_PREFIX",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ]) {
    delete env[name];
  }
  return env;
}

function git(args: readonly string[], cwd: string, logPath?: string): string {
  const result = spawnSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: gitEnvironment(),
  });
  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  if (result.error !== undefined) {
    throw new RunnerError(`git ${args.join(" ")} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    if (logPath !== undefined) {
      appendLog(logPath, `loom: git ${args.join(" ")} failed`);
      if (stderr !== "") appendLog(logPath, stderr);
    }
    throw new RunnerError(`git ${args.join(" ")} failed: ${stderr}`);
  }
  if (logPath !== undefined && stdout !== "") appendLog(logPath, stdout);
  return stdout;
}

/**
 * Prepare the one worktree this run owns. A stale directory at the same path is
 * removed first, so a retried job cannot inherit an earlier attempt's files.
 */
export function prepareWorktree(job: Job, options: PrepareOptions = {}): PreparedWorktree {
  const cwd = options.cwd ?? process.cwd();
  const root = options.worktreesDir === undefined
    ? resolve(cwd, DEFAULT_WORKTREES_DIR)
    : isAbsolute(options.worktreesDir)
      ? options.worktreesDir
      : resolve(cwd, options.worktreesDir);
  const repo = options.repoPath ?? resolveRepo(job.repo, cwd);
  const path = join(root, safeId(job.id));
  const branch = `job/${safeId(job.id)}`;

  mkdirSync(root, { recursive: true });

  if (existsSync(path)) {
    if (options.logPath !== undefined) {
      appendLog(options.logPath, `loom: removing stale worktree ${path}`);
    }
    try {
      git(["-C", repo, "worktree", "remove", "--force", path], cwd, options.logPath);
    } catch {
      // Not registered as a worktree: the path is still ours to remove.
    }
    rmSync(path, { recursive: true, force: true });
  }
  try {
    git(["-C", repo, "worktree", "prune"], cwd, options.logPath);
  } catch {
    // Pruning is housekeeping; the add below is the operation that matters.
  }

  git(
    ["-C", repo, "worktree", "add", "-B", branch, path, job.base],
    cwd,
    options.logPath,
  );
  return { path, branch, repo };
}

/**
 * Whether the command picks its own program, by naming an executable file and
 * nothing else. Anything with a pipe, a sequence or an assignment needs the
 * shell to read it, and `exec` would only be the first word.
 */
function commandSplits(command: string): boolean {
  const trimmed = command.trim();
  return /[|&;<>()$`]/.test(trimmed) || /\s/.test(trimmed);
}

/**
 * Where the adapter keeps the child's usage report, beside the logs.
 * dirname twice is the repository's `var/`, so only the last part is joined:
 * `var/log/<id>.log` -> `var/usage/<id>.jsonl`.
 */
function usageFile(logPath: string): string {
  return join(
    dirname(dirname(logPath)),
    basename(DEFAULT_USAGE_DIR),
    `${basename(logPath, ".log")}.jsonl`,
  );
}

/** Quote one argument for the shell the agent command runs under. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Run the agent with stdout and stderr going to the log. `detached` puts the
 * child in its own process group, so the timeout can kill the group rather than
 * only the shell that started it.
 */
export function runAgent(options: AgentOptions): Promise<AgentResult> {
  const now = options.now ?? Date.now;
  const started = now();
  const logFd = openSync(options.logPath, "a");
  // The local adapter's own bookkeeping: a fresh, empty report each attempt, so
  // a retry never inherits an earlier attempt's numbers.
  const usagePath = usageFile(options.logPath);
  rmSync(usagePath, { force: true });
  mkdirSync(dirname(usagePath), { recursive: true });
  writeFileSync(usagePath, "");
  const readReport = (): Pick<AgentResult, "usage" | "usageNotes"> => {
    const reported = readUsage(usagePath);
    return { usage: reported.usage, usageNotes: reported.notes };
  };
  // AGENT_CMD is trusted configuration; the three arguments are the runner's
  // and are quoted, so a job id or path cannot become shell syntax. An agent
  // that is a script is started by name, so a stop reaches that process and not
  // the shell the interpreter was started under: the interpreter's own trap runs
  // before the shell's in that arrangement, and a stop would then be quiet.
  const direct = commandSplits(options.command) ? [] : ["exec"];
  const commandLine = [
    ...direct,
    options.command,
    shellQuote(options.worktree),
    shellQuote(options.task),
    shellQuote(options.logPath),
  ].join(" ");

  return new Promise<AgentResult>((settle) => {
    let child: ChildProcess;
    try {
      child = spawn(commandLine, [], {
        cwd: options.worktree,
        env: { ...options.env, LOOM_USAGE_FILE: usagePath },
        detached: true,
        shell: true,
        stdio: ["ignore", logFd, logFd],
      });
    } catch (error) {
      closeSync(logFd);
      appendLog(options.logPath, `loom: could not spawn AGENT_CMD: ${String(error)}`);
      settle({
        exitCode: null,
        signal: null,
        timedOut: false,
        stopped: false,
        stopSignal: null,
        elapsedMs: now() - started,
        ...readReport(),
      });
      return;
    }

    let done = false;
    let timedOut = false;
    let stopped = false;
    let overBudget = false;
    let stopSignal: "SIGTERM" | "SIGKILL" | null = null;
    let timer: NodeJS.Timeout | undefined;
    let capTimer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;
    const graceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      if (capTimer !== undefined) clearTimeout(capTimer);
      options.stop?.removeEventListener("abort", onStop);
      // What the run had spent when it ended, from the same file the row is
      // priced from: a stopped run's log says what it cost.
      if (options.capMicroUsd !== undefined && options.capMicroUsd > 0) {
        const spent = runCostMicros(readUsage(usagePath).usage, rates);
        if (spent !== undefined) {
          appendLog(options.logPath, `loom: spend ${spent} micro-USD of the run cap ${options.capMicroUsd}`);
        }
      }
      // A `SIGKILL` still owed is sent when the grace timer fires, even though
      // the run has settled: it is for whatever the agent started and left
      // behind in the group. The timer is unref'd, so a process that is exiting
      // does not wait for it.
      graceTimer?.unref();
      closeSync(logFd);
      settle({
        exitCode: code,
        signal,
        timedOut,
        stopped,
        stopSignal,
        overBudget,
        elapsedMs: now() - started,
        ...readReport(),
      });
    };

    /**
     * Stop the agent's process group in two steps: `SIGTERM` so it can clean
     * up, then `SIGKILL` once the grace has passed and it is still there.
     */
    const stop = (why: string): void => {
      if (done || stopped) return;
      stopped = true;
      stopSignal = "SIGTERM";
      appendLog(options.logPath, `loom: ${why}; SIGTERM to process group`);
      signalProcessGroup(child, "SIGTERM");
      if (graceMs <= 0) {
        stopSignal = "SIGKILL";
        appendLog(options.logPath, "loom: no grace; SIGKILL to process group");
        killProcessGroup(child);
        return;
      }
      graceTimer = setTimeout(() => {
        if (done) {
          // The run is settled. Whatever is still in the group is killed late,
          // and said in the group's own place: the run's log is closed.
          killProcessGroup(child);
          return;
        }
        stopSignal = "SIGKILL";
        appendLog(
          options.logPath,
          `loom: still running ${graceMs} ms after SIGTERM; SIGKILL to process group`,
        );
        killProcessGroup(child);
      }, graceMs);
      graceTimer.unref();
    };

    const onStop = (): void => {
      stop("the hold was refused; the fence is stale, so the job is no longer ours");
    };

    child.once("error", (error) => {
      appendLog(options.logPath, `loom: agent process error: ${error.message}`);
      finish(null, null);
    });
    child.once("close", (code, signal) => finish(code, signal));

    if (options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (done || stopped) return;
        timedOut = true;
        stop(`timed out after ${options.timeoutMs} ms`);
      }, options.timeoutMs);
      timer.unref();
    }

    if (options.stop !== undefined) {
      if (options.stop.aborted) onStop();
      else options.stop.addEventListener("abort", onStop, { once: true });
    }

    // The rate table the ledger prices this run's row with: the shipped rates,
    // read on the run's date, so the cap and the row agree to the micro.
    const rates: Rates = (kind, model) =>
      resolveRate(PRICES, kind, model, new Date(started).toISOString().slice(0, 10));

    // The run's cap, read while the run goes on. It prices what the agent has
    // reported so far, not what the row will say at the end: a run that waits
    // until it ends to notice its price is a run that spends what its cap was
    // meant to stop. Below the cap the reading goes in the log, so a person
    // reading a stopped run can see what it had spent when it stopped.
    const capEveryMs = options.capEveryMs ?? DEFAULT_CAP_POLL_MS;
    if (options.capMicroUsd !== undefined && options.capMicroUsd > 0 && capEveryMs > 0) {
      const cap = options.capMicroUsd;
      const price = (): void => {
        if (done) return;
        const spent = runCostMicros(readUsage(usagePath).usage, rates);
        if (spent === undefined) return;
        if (runCapPassed(spent, cap)) {
          overBudget = true;
          stop(`over budget: ${spent} micro-USD spent, the run cap is ${cap}`);
          return;
        }
        appendLog(options.logPath, `loom: spend ${spent} micro-USD of the run cap ${cap}`);
      };
      capTimer = setTimeout(function tick(): void {
        price();
        if (done) return;
        capTimer = setTimeout(tick, capEveryMs);
        capTimer.unref();
      }, capEveryMs);
      capTimer.unref();
    }
  });
}

/** Send `signal` to the child's process group; fall back to the child alone. */
function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
    return;
  } catch {
    // Not a group leader, or already gone: try the child itself.
  }
  try {
    child.kill(signal);
  } catch {
    // Already dead: the close event will settle the run.
  }
}

/** SIGKILL the child's process group; fall back to the child alone. */
function killProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
    return;
  } catch {
    // Not a group leader, or already gone: try the child itself.
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already dead: the close event will settle the run.
  }
}

/** A job id names a path and a branch, so it may not leave its directory. */
function safeId(id: string): string {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) ||
    id.includes("..") ||
    id.endsWith(".lock")
  ) {
    throw new RunnerError(
      `job id "${id}" cannot name a worktree: letters, digits, dot, dash and underscore only`,
    );
  }
  return id;
}

/** `Name <email>`, from the deployment or the default machine identity. */
export function gitIdentity(value: string | undefined): { name: string; email: string } {
  const raw = (value ?? "").trim() === "" ? DEFAULT_GIT_IDENTITY : (value ?? "").trim();
  const parsed = /^(.+?)\s*<([^<>\s]+)>$/.exec(raw);
  if (parsed === null) {
    throw new ConfigurationError(`LOOM_GIT_IDENTITY must read "Name <email>"; it reads ${JSON.stringify(raw)}`);
  }
  return { name: (parsed[1] ?? "").trim(), email: parsed[2] ?? "" };
}

/** The commit a ref names, or null when git cannot say. `base` may be a branch name. */
function refTip(worktree: string, ref: string): string | null {
  try {
    return git(["-C", worktree, "rev-parse", "--verify", ref], worktree).trim();
  } catch {
    return null;
  }
}

/** The commit a branch points at, or null when git cannot say. */
function branchTip(worktree: string, branch: string): string | null {
  try {
    return git(["-C", worktree, "rev-parse", "--verify", `refs/heads/${branch}`], worktree).trim();
  } catch {
    return null;
  }
}

function branchExists(worktree: string, branch: string): boolean {
  try {
    git(["-C", worktree, "rev-parse", "--verify", `refs/heads/${branch}`], worktree);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the run's work ended up, once the agent has stopped.
 *
 * The agent works in a worktree on `job/<id>`, but nothing stops it from making
 * a branch of its own and committing there: on 4 Dec a worker for 0053 did
exactly that, its checks were green, and the run failed because the job's
 * branch still sat at its base. So the runner reads `HEAD` and finds the commit
 * wherever it is.
 *
 * `branch` is the branch `HEAD` is on, `null` when `HEAD` is detached. `moved`
 * says the job's branch was pointed at `head` because the work was on another
 * branch. `refused` names both commits when `HEAD` is not a descendant of the
 * job's base: the gate would test something the base never held.
 */
export interface RunHead {
  head: string | null;
  branch: string | null;
  moved: boolean;
  refused: string | null;
}

/**
 * Read `HEAD` after the agent ends, and move the job's branch to it when the
 * work is a descendant of the base on a branch the agent made.
 */
export function findHead(worktree: string, branch: string, base: string, logPath: string): RunHead {
  const head = refTip(worktree, "HEAD");
  if (head === null) return { head: null, branch: null, moved: false, refused: null };
  // `symbolic-ref` names the branch `HEAD` is on, or fails on a detached head,
  // which is the distinction that matters here.
  let branchName: string | null = null;
  try {
    branchName = git(["-C", worktree, "symbolic-ref", "--short", "HEAD"], worktree);
  } catch {
    branchName = null;
  }
  if (branchName === branch) return { head, branch: branchName, moved: false, refused: null };

  // The job's base as the worktree names it: the commit `HEAD` must descend from.
  const baseCommit = refTip(worktree, base) ?? base;
  let descendant = false;
  try {
    git(["-C", worktree, "merge-base", "--is-ancestor", baseCommit, head], worktree);
    descendant = true;
  } catch {
    descendant = false;
  }
  if (!descendant) {
    const refused =
      `the run left HEAD at ${head.slice(0, 7)}` +
      (branchName === null ? " (detached)" : ` on ${branchName}`) +
      `, which is not a descendant of the base ${baseCommit.slice(0, 7)}`;
    appendLog(logPath, `loom: ${refused}`);
    return { head, branch: branchName, moved: false, refused };
  }

  // The work is on a branch the agent made, and it descends from the base. The
  // job's branch moves to it, so the gate reads the commit the work is in.
  git(["-C", worktree, "branch", "-f", branch, head], worktree);
  appendLog(
    logPath,
    `loom: the worker made ${branchName === null ? "a detached head" : `branch ${branchName}`}; ` +
      `moved ${branch} to ${head.slice(0, 7)}`,
  );
  return { head, branch: branchName, moved: true, refused: null };
}

function asProject(value: string): string {
  const project = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  if (project === "") {
    throw new RunnerError(`project "${value}" has no letters or digits to name it by`);
  }
  return project;
}

/** `loom` for a repository called `loom.git`, or an explicit project name. */
function projectFor(job: Job, explicit: string | undefined, env: NodeJS.ProcessEnv): Project {
  const named = explicit ?? env.LOOM_PROJECT;
  if (named !== undefined) return asProject(named);
  const fromRepo = basename(job.repo).replace(/\.git$/, "");
  try {
    return asProject(fromRepo);
  } catch {
    return "loom";
  }
}

function textFlag(flags: Record<string, string | true>, name: string): string | undefined {
  const value = flags[name];
  if (value === true) throw new RunnerError(`--${name} needs a value`);
  return value;
}

function integerFlag(
  flags: Record<string, string | true>,
  name: string,
  fallback?: number,
): number {
  const value = textFlag(flags, name);
  if (value === undefined) {
    if (fallback !== undefined) return fallback;
    throw new RunnerError(`--${name} is required`);
  }
  if (!/^\d+$/.test(value)) {
    throw new RunnerError(`--${name} must be a whole number, got "${value}"`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RunnerError(`--${name} is out of range: "${value}"`);
  }
  return n;
}

/**
 * Run one claimed job: prepare, execute, record. When `jobs` is supplied the
 * runner also reports the outcome, presenting the fence it was granted.
 *
 * A preparation failure is still a failed run, and still leaves a log. The
 * ledger row is attempted for every claimed run, because a run that happened
 * without a row is a month that does not add up.
 */
export async function runJob(
  job: Job,
  lease: Lease,
  options: RunOptions = {},
): Promise<RunOutcome> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const id = safeId(job.id);
  const startedAt = now();
  const logPath = resolve(cwd, DEFAULT_LOG_DIR, `${id}.log`);
  const branch = `job/${id}`;
  const worktreeRoot = options.worktreesDir === undefined
    ? resolve(cwd, DEFAULT_WORKTREES_DIR)
    : isAbsolute(options.worktreesDir)
      ? options.worktreesDir
      : resolve(cwd, options.worktreesDir);
  const worktreePath = join(worktreeRoot, id);

  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, "");
  appendLog(logPath, `loom: run ${job.id} fence ${lease.fence} worker ${lease.worker}`);
  appendLog(logPath, `loom: base ${job.base} repo ${job.repo} task ${job.task}`);

  let prepared: PreparedWorktree | undefined;
  let agent: AgentResult = {
    exitCode: null,
    signal: null,
    timedOut: false,
    stopped: false,
    stopSignal: null,
    elapsedMs: 0,
  };
  // Aborted when the store refuses a hold: the job is no longer ours, so the
  // agent is stopped at the next heartbeat rather than at its timeout.
  const stop = new AbortController();
  let error: string | null = null;
  let reason: FailureReason | null = null;
  // The model the job names, or "" when it names none and runs `LOOM_MODEL`.
  let jobModel = "";
  // What the agent is handed: the job's task as it stands, or, when the job
  // names an input commit, the file at that path inside the worktree.
  let taskPath = job.task;

  let holdTimer: NodeJS.Timeout | undefined;
  try {
    // Read here, not above, so a setting that cannot be read is a failed run
    // with a log, not a refusal before the run exists.
    const timeoutMs = options.timeoutMs ?? timeoutFromEnvironment(env);
    // The most this run may cost. A deployment that names no cap keeps the old
    // rule: the run ends when the agent does, or at its timeout.
    const capMicroUsd = options.capMicroUsd ?? runCapFromEnvironment(env);
    if (capMicroUsd > 0) {
      appendLog(logPath, `loom: run cap ${capMicroUsd} micro-USD (LOOM_RUN_CAP_USD)`);
    }
    // The model this job runs. A job that names none runs LOOM_MODEL, which the
    // worker's preflight has checked; one that names a model outside
    // LOOM_MODELS_ALLOWED is refused here, before the worktree is made.
    jobModel = (job.model ?? "").trim();
    const refusal = modelRefusal(job, env.LOOM_MODELS_ALLOWED);
    if (refusal !== null) throw new ConfigurationError(refusal);
    if (jobModel !== "") appendLog(logPath, `loom: model ${jobModel} (the job names it)`);
    prepared = prepareWorktree(job, {
      cwd,
      worktreesDir: worktreeRoot,
      repoPath: options.repoPath,
      logPath,
    });
    appendLog(logPath, `loom: worktree ${prepared.path} branch ${prepared.branch}`);
    if (job.inputCommit !== null) {
      taskPath = inputCommitPath(job, prepared.path, logPath);
    }

    const command = env.AGENT_CMD?.trim();
    if (command === undefined || command === "") {
      throw new RunnerError("AGENT_CMD is required");
    }

    // Per run, and empty: a retried job does not inherit an earlier attempt's
    // home. A deployment that names `LOOM_HOME` keeps one home, and it is never
    // wiped: it holds what the deployment provisioned, and nothing a run writes
    // is a credential (0020).
    const home = join(resolve(cwd, DEFAULT_HOME_DIR), id);
    rmSync(home, { recursive: true, force: true });
    mkdirSync(home, { recursive: true });
    const identity = gitIdentity(env.LOOM_GIT_IDENTITY);
    appendLog(logPath, `loom: home ${home} commits as ${identity.name} <${identity.email}>`);

    // A job that names a model runs on it. The model reaches the agent the way
    // the worker tells it: `LOOM_JOB_MODEL` carries the job's model into the
    // child's environment, and the agent command the deployment set reads it in
    // place of `LOOM_MODEL`. With no model on the job the variable is empty and
    // the deployment's model stands, which is the rule older callers rely on.
    const childEnv = agentEnvironment(env, {
      ...(jobModel === "" ? {} : { LOOM_JOB_MODEL: jobModel }),
      GIT_AUTHOR_NAME: identity.name,
      GIT_AUTHOR_EMAIL: identity.email,
      GIT_COMMITTER_NAME: identity.name,
      GIT_COMMITTER_EMAIL: identity.email,
      LOOM_JOB_ID: job.id,
      LOOM_JOB_FENCE: String(lease.fence),
      LOOM_REPO: job.repo,
      LOOM_BASE: job.base,
      LOOM_TASK: taskPath,
      LOOM_WORKTREE: prepared.path,
      LOOM_LOG: logPath,
      LOOM_USAGE_FILE: usageFile(logPath),
      CARGO_TARGET_DIR: join(worktreeRoot, `${job.id}.target`),
      CARGO_INCREMENTAL: "0",
    }, home);

    const holdEveryMs = ttlMs > 0 ? Math.max(1, Math.floor(ttlMs / 3)) : 0;
    if (options.jobs !== undefined && ttlMs > 0) {
      const every = holdEveryMs;
      holdTimer = setInterval(() => {
        void options.jobs
          ?.hold(job.id, lease.fence, now(), ttlMs)
          .then((held) => {
            if (!held && !stop.signal.aborted) {
              appendLog(logPath, "loom: hold refused; the fence is stale");
              stop.abort();
            }
          });
      }, every);
      holdTimer.unref();
    }

    agent = await runAgent({
      command,
      worktree: prepared.path,
      task: taskPath,
      logPath,
      env: childEnv,
      timeoutMs,
      stopGraceMs: options.stopGraceMs ?? stopGraceFromEnvironment(env),
      capMicroUsd,
      // At each hold. With no lease to hold there is no interval, so the cap
      // keeps its own: a run still has a price when nobody is holding it.
      capEveryMs: holdEveryMs > 0 ? holdEveryMs : DEFAULT_CAP_POLL_MS,
      stop: stop.signal,
      now,
    });
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    if (caught instanceof ConfigurationError) {
      reason = "configuration";
      appendLog(logPath, `loom: configuration: ${error}`);
    } else {
      appendLog(logPath, `loom: ${error}`);
    }
  } finally {
    if (holdTimer !== undefined) clearInterval(holdTimer);
  }

  const endedAt = now();
  const elapsedMs = Math.max(1, endedAt - startedAt);
  appendLog(
    logPath,
    `loom: exit ${agent.exitCode ?? "none"} signal ${agent.signal ?? "none"} timedOut=${agent.timedOut} stopped=${agent.stopped} elapsedMs=${elapsedMs}`,
  );
  if (agent.stopped) {
    appendLog(
      logPath,
      `loom: the agent was stopped with ${agent.stopSignal}; its ledger row is still written`,
    );
  }
  // A pass of the cap is not the agent's work, so the run is failed whatever the
  // agent's exit status says, and the reason is the one that parks the thread.
  let outcome: "succeeded" | "failed" =
    error === null && !agent.timedOut && !agent.overBudget && agent.exitCode === 0
      ? "succeeded"
      : "failed";
  if (agent.overBudget === true) {
    reason = "over-budget";
    error ??= `the run passed LOOM_RUN_CAP_USD after ${elapsedMs} ms`;
    appendLog(
      logPath,
      "loom: over-budget: the run passed LOOM_RUN_CAP_USD; no attempt by this agent settles that",
    );
  }

  // The candidate a green result offers the gate: the branch and the head it
  // held when the run ended. Read once, here, so the gate tests that commit and
  // not whatever the branch points at when the lander arrives.
  //
  // First, find where the work ended up: an agent may have made a branch of its
  // own and committed there, and a run whose checks are green on that branch is
  // work, not an empty job branch (0084).
  let left: RunHead | null = null;
  if (outcome === "succeeded" && prepared !== undefined) {
    left = findHead(prepared.path, prepared.branch, job.base, logPath);
    if (left.refused !== null) {
      outcome = "failed";
      error = left.refused;
    }
  }

  let candidate: JobCandidate | null = null;
  if (outcome === "succeeded" && prepared !== undefined) {
    if (!branchExists(prepared.path, prepared.branch)) {
      outcome = "failed";
      error = `the run left no branch ${prepared.branch}`;
      appendLog(logPath, `loom: ${error}`);
    } else {
      // The branch exists; did it move? The agent may report success having
      // committed nothing, and a branch that still sits at its base is not work.
      const tip = branchTip(prepared.path, prepared.branch);
      const base = refTip(prepared.path, job.base);
      if (tip !== null && base !== null && tip === base) {
        outcome = "failed";
        error = `the run left no commit on ${prepared.branch}; the branch still sits at ${base.slice(0, 7)}`;
        appendLog(logPath, `loom: ${error}`);
      } else if (tip !== null) {
        candidate = { branch: prepared.branch, head: tip };
      } else {
        // The branch is there but git cannot name its head: the gate has
        // nothing to test, so the run is not green.
        outcome = "failed";
        error = `git cannot name the head of ${prepared.branch}`;
        appendLog(logPath, `loom: ${error}`);
      }
    }
  }

  // What the adapter reports, read once, before the row: the row is written once.
  for (const note of agent.usageNotes ?? []) appendLog(logPath, note);
  if (agent.usage === undefined) appendLog(logPath, "loom: usage: the run reported none");
  const usage = agent.usage;

  // The model the job names is the model that ran. Usage names the model the
  // provider answered with, so a difference is a deployment that ran something
  // other than what the caller asked for: the run fails for `configuration`,
  // and the log says both ids.
  if (jobModel !== "" && usage !== undefined && usage.model !== null) {
    const ran = bareModel(usage.model);
    if (ran !== bareModel(jobModel)) {
      reason = "configuration";
      outcome = "failed";
      const message =
        `the job names model ${jobModel}; the run reported ${usage.model}`;
      error = message;
      appendLog(logPath, `loom: configuration: ${message}`);
    }
  }

  // A run the store will not take as green names no candidate: the branch it
  // left is still there, but there is nothing the gate may land.
  if (outcome !== "succeeded") candidate = null;

  let ledgerRunId: string | null = null;
  let ledgerError: string | null = null;
  const project = projectFor(job, options.project, env);
  try {
    const ledger = options.ledger ?? Ledger.open(join(cwd, DEFAULT_DB));
    try {
      const record = ledger.addRun({
        runId: `${job.id}#${lease.fence}`,
        project,
        kind: options.kind ?? "task",
        startedAt: new Date(startedAt).toISOString(),
        endedAt: new Date(endedAt).toISOString(),
        sessionId: options.sessionId ?? null,
        issue: null,
        repo: job.repo,
        measured: {
          sandboxMs: elapsedMs,
          cpuMs: null,
          vcpuMilli: 0,
          mib: 0,
          diskMb: 0,
          model: usage?.model ?? null,
          tokensIn: usage?.tokensIn ?? 0,
          tokensOut: usage?.tokensOut ?? 0,
          tokensCached: usage?.tokensCached ?? 0,
          tokensCacheWrite: usage?.tokensCacheWrite ?? 0,
        },
      }, { allowUnpriced: env.LOOM_ALLOW_UNPRICED === "1" });
      ledgerRunId = record.runId;
    } finally {
      if (options.ledger === undefined) ledger.close();
    }
  } catch (caught) {
    ledgerError = caught instanceof Error ? caught.message : String(caught);
    appendLog(logPath, `loom: ledger row refused: ${ledgerError}`);
    // No rate prices the model: the rates table is the deployment's, and the
    // ledger still refuses to guess. The refusal is not the agent's work.
    if (caught instanceof CostError && /^no rate for /.test(ledgerError)) {
      reason = "configuration";
      appendLog(
        logPath,
        `loom: configuration: model ${JSON.stringify(usage?.model ?? null)} has no rate in the rates table ` +
          "(add its price, or set LOOM_ALLOW_UNPRICED=1 to write an unpriced row)",
      );
    }
  }

  let finished: boolean | null = null;
  if (options.jobs !== undefined) {
    try {
      finished = await options.jobs.finish(job.id, lease.fence, outcome, endedAt, candidate);
      if (!finished) appendLog(logPath, "loom: result refused; the fence is stale");
    } catch (caught) {
      finished = false;
      const message = caught instanceof Error ? caught.message : String(caught);
      appendLog(logPath, `loom: result refused: ${message}`);
    }
  }

  return {
    ...agent,
    jobId: job.id,
    outcome,
    worktree: prepared?.path ?? worktreePath,
    branch,
    candidate,
    logPath,
    ledgerRunId,
    ledgerError,
    reason,
    finished,
    error,
    startedAt,
    endedAt,
  };
}

/* ------------------------------------------------------------------ *
 * the fix loop's call site
 * ------------------------------------------------------------------ */

/** What the loop needs from the caller: where it runs, and the store the fix task goes to. */
export interface HealContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
  jobs: Jobs;
  now: () => number;
}

/** The id `plan/issues` gives a task file: a number, a dash, a slug. */
const ISSUE_ID = /^\d+-[A-Za-z0-9._-]+$/;

/**
 * The issue a job works on, or `undefined` when it names none. A fix job
 * carries it in its source (`fix:<issue>`); any other job names it by the base
 * name of its task file, when that is an issue id.
 */
export function issueOf(job: Job): string | undefined {
  if (job.source.startsWith("fix:")) {
    const named = job.source.slice("fix:".length);
    return named === "" ? undefined : named;
  }
  const name = basename(job.task).replace(/\.md$/, "");
  return ISSUE_ID.test(name) ? name : undefined;
}

/** The commit a job's branch ended on, or the job's base when the run left none. */
function branchHead(worktree: string, branch: string, base: string): string {
  try {
    return git(["-C", worktree, "rev-parse", "--verify", `refs/heads/${branch}`], worktree);
  } catch {
    return base;
  }
}

function issueText(job: Job): string {
  try {
    return readFileSync(job.task, "utf8");
  } catch {
    return "";
  }
}

/** The commit the working tree is on, read in that tree. */
function headCommit(worktree: string): string {
  return git(["-C", worktree, "rev-parse", "HEAD"], worktree);
}

/**
 * The brief this run reads, as the job's input commit holds it.
 *
 * With an input commit the task is a path inside the repository, and the file
 * the run reads must be the one that commit holds. The check comes before the
 * agent starts: a worktree whose task differs from the file its commit holds is
 * reading something no commit names, which is the fault the input commit exists
 * to prevent (`JOB-input-commit`).
 *
 * The check does not assume the worktree is cut from the input commit: the
 * commit the job names may be the base or an ancestor of it, and what is
 * compared is the file, not the tree.
 */
function inputCommitPath(job: Job, worktree: string, logPath: string): string {
  const commit = (job.inputCommit ?? "").trim();
  if (commit === "") {
    throw new ConfigurationError("the job names an empty input commit");
  }
  const root = git(["-C", worktree, "rev-parse", "--show-toplevel"], worktree);
  const relative = normalizeTaskPath(job.task, commit);
  appendLog(logPath, `loom: input commit ${commit} task ${relative}`);
  const path = join(root, relative);
  if (!sameFile(path, worktree, commit, relative, logPath)) {
    const head = headCommit(worktree);
    appendLog(
      logPath,
      `loom: the task at ${relative} does not match input commit ${commit}; the worktree is on ${head}`,
    );
    throw new ConfigurationError(
      `task ${relative} does not match input commit ${commit}: the file at that path in the worktree ` +
        "is not the one that commit holds",
    );
  }
  return path;
}

/**
 * The task path as a path inside the repository. A relative path is taken as it
 * is; an absolute path, or one that climbs out of the tree, names something no
 * input commit holds.
 */
function normalizeTaskPath(task: string, commit: string): string {
  const relative = task.replace(/^\.\//, "");
  const climbs = relative.split(/[\\/]/).includes("..");
  if (isAbsolute(relative) || climbs) {
    throw new ConfigurationError(
      `task ${task} is not a path inside the repository, which an input commit ` +
        `(${commit}) requires`,
    );
  }
  return relative;
}

/** What a commit holds at `relative`, as bytes: `undefined` when it holds nothing. */
function fromCommit(worktree: string, commit: string, relative: string): Buffer | undefined {
  const shown = spawnSync("git", ["-C", worktree, "show", `${commit}:${relative}`], {
    env: gitEnvironment(),
  });
  if (shown.error !== undefined || shown.status !== 0) return undefined;
  return shown.stdout;
}

/**
 * Whether the file at `relative` in the worktree holds what `commit` holds
 * there. A file absent from the commit, absent from the worktree, or with
 * different bytes is a mismatch.
 */
function sameFile(
  path: string,
  worktree: string,
  commit: string,
  relative: string,
  logPath: string,
): boolean {
  const inCommit = fromCommit(worktree, commit, relative);
  if (inCommit === undefined) {
    appendLog(logPath, `loom: input commit ${commit} holds no ${relative}`);
    return false;
  }
  let onDisk: Buffer;
  try {
    onDisk = readFileSync(path);
  } catch {
    appendLog(logPath, `loom: the worktree holds no ${relative}`);
    return false;
  }
  return inCommit.equals(onDisk);
}

async function heal(failure: Failure, job: Job, context: HealContext): Promise<FixResult> {
  const db = FixDb.open(join(context.cwd, DEFAULT_FIX_DB));
  try {
    return await onFailure(failure, issueText(job), {
      jobs: context.jobs,
      db,
      now: context.now,
      cwd: context.cwd,
      agent: job.agent,
    });
  } finally {
    db.close();
  }
}

/**
 * A failed run becomes at most one fix task. A run that succeeded, a run whose
 * result the store refused (the fence went stale: another holder owns the job
 * now), a run that failed for `configuration` or `over-budget`, and a job that
 * names no issue enqueue nothing.
 */
export async function healRun(
  outcome: RunOutcome,
  job: Job,
  context: HealContext,
): Promise<FixResult | undefined> {
  if (outcome.outcome === "succeeded" || outcome.finished !== true) return undefined;
  const issue = issueOf(job);
  if (issue === undefined) return undefined;
  const command = context.env.AGENT_CMD?.trim();
  const failure = failureFromRun(outcome, job, {
    issue,
    command: command === undefined || command === "" ? "AGENT_CMD" : command,
  });
  return failure === undefined ? undefined : heal(failure, job, context);
}

/**
 * A land the candidate failed (`checks-failed` or `policy`) becomes at most one
 * fix task, on the head that was refused. Any other refusal enqueues nothing.
 */
export async function healLand(
  result: LandResult,
  job: Job,
  worktree: string,
  context: HealContext,
): Promise<FixResult | undefined> {
  const issue = issueOf(job);
  if (issue === undefined) return undefined;
  const failure = failureFromLand(result, {
    issue,
    repo: job.repo,
    head: branchHead(worktree, `job/${job.id}`, job.base),
  });
  return failure === undefined ? undefined : heal(failure, job, context);
}

/** One line for what the loop did. */
export function describeFix(job: Job, result: FixResult): string {
  return result.kind === "needs-human"
    ? `fix ${issueOf(job) ?? job.id}: needs:human after ${result.attempts} attempts`
    : `fix ${result.job.id} ${result.kind === "enqueued" ? "queued" : "already queued"} (attempt ${result.attempt}) task=${result.taskPath}`;
}

/**
 * The weaver a job belongs to, when a weaver enqueued it: its source reads
 * `weaver:<id>`. The run's ledger row carries that id, so the weaver's sentence
 * reports what its runs cost.
 */
export function weaverOf(job: Job): string | null {
  const prefix = "weaver:";
  if (!job.source.startsWith(prefix)) return null;
  const id = job.source.slice(prefix.length);
  return id === "" ? null : id;
}

/**
 * The worker program's body (`src/worker-main.ts`, `bin/loom-worker`): claim
 * one job, run it, report it. One process, one job; how many run at once is how
 * many workers are started. `--session` names the ledger row's session; without
 * it a weaver's job names its weaver.
 */
export async function runnerCommand(
  argv: readonly string[],
  deps: RunnerDeps = {},
): Promise<number> {
  const { flags } = parseArgs(["run", ...argv]);
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));

  const store = deps.jobs ?? Store.open(join(cwd, DEFAULT_DB));
  try {
    const worker = textFlag(flags, "worker") ?? env.WORKER_ID ?? hostname();
    const ttlMs = integerFlag(flags, "ttl", DEFAULT_TTL_MS);
    // Only a flag is read before the claim. A bad environment setting is read
    // by the run, which fails with the reason `configuration`.
    const timeoutMs = textFlag(flags, "timeout") === undefined
      ? undefined
      : integerFlag(flags, "timeout");
    const lease = await store.claim(worker, ttlMs, now());
    if (lease === null) {
      out("nothing to claim");
      return 0;
    }
    const job = await store.job(lease.jobId);
    if (job === undefined) {
      err(`loom run: claimed ${lease.jobId} but the store has no such job`);
      return 2;
    }

    const result = await runJob(job, lease, {
      cwd,
      env,
      timeoutMs,
      ttlMs,
      project: textFlag(flags, "project"),
      sessionId: textFlag(flags, "session") ?? weaverOf(job),
      now,
      jobs: store,
    });
    out(
      `run ${result.jobId} ${result.outcome} exit=${result.exitCode ?? "-"} ms=${result.elapsedMs} log=${result.logPath} branch=${result.branch}` +
        // Why the run ended, when it was not the agent's work: the reader of
        // this line is a person, and `failed` alone does not say what to change.
        (result.reason === null ? "" : ` reason=${result.reason}`),
    );
    if (result.error !== null) err(`loom run: ${result.error}`);
    try {
      const fix = await healRun(result, job, { cwd, env, jobs: store, now });
      if (fix !== undefined) out(describeFix(job, fix));
    } catch (caught) {
      err(`loom run: fix: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
    if (result.ledgerError !== null) err(`loom run: ledger: ${result.ledgerError}`);
    return result.outcome === "succeeded" && result.ledgerError === null && result.finished !== false
      ? 0
      : 1;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    err(`loom run: ${message}`);
    return 2;
  } finally {
    if (deps.jobs === undefined) store.close();
  }
}
