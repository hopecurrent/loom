// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The tick: one pass of the timer that calls loom.
 *
 * A weaver is one long command that polls a batch and exits. Loom also runs
 * where no process lives for long: a timer outside loom calls `loom weaver
 * tick` once, and that call does one pass and exits.
 *
 * One pass is five steps, in this order, and each is one place in this file:
 *
 *  1. take the tick lock for the target; a tick that finds it held exits 0,
 *     because the holder is about to do this pass;
 *  2. update the clone's base branch from the remote (`fetchRemote`), and stop
 *     when it cannot fast-forward;
 *  3. build the view: the approved issues, the threads, the jobs and leases,
 *     the `main` commit, the day's spend from the ledger, and the caps and
 *     allowed models from the environment;
 *  4. call `decide` with the view and `now`;
 *  5. print one line per action, and apply `open-thread`, `enqueue`, `cancel`,
 *     `reap`, `park`, `land`, `remove-worktree` and `notify`, each in its own
 *     transaction, in the order `decide` returned them.
 *
 * The tick decides nothing of its own: every answer is `decide`'s
 * (`src/core/decide.ts`). The only rows it writes are the ones those actions
 * name — the thread a first pass opens, the job and the thread's move that a
 * later pass queues together, the job a `cancel` takes away, the leases a
 * `reap` takes back, and the thread a `park` stops. A `land` moves the thread
 * to `landed` or back to `ready` with the gate's refusal, and a
 * `remove-worktree` takes a landed thread's attempts out of the clone and its
 * `job/` branches off the remote. A `notify` writes no row at all: it hands the
 * action's sentence to `NOTIFY_CMD`, as the weaver does. The clock is an
 * argument, as it is everywhere in the core.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ThreadApproved } from "./approved.ts";
import type { ThreadApprovedIssue } from "./approved.ts";
import type { Action, ApprovedView, LandView, Thread, View } from "./core/index.ts";
import { decide, isTerminal } from "./core/index.ts";
import { FIX_TASKS_DIR, MAX_FIX_ATTEMPTS, fixTaskText, taskPathFor } from "./fix.ts";
import type { Failure } from "./fix.ts";
import { FORGE_PATH, LocalForge, forgeChoice } from "./forge.ts";
import type { Candidate, Forge } from "./forge.ts";
import { DEFAULT_LAND_DB, LandDb } from "./land.ts";
import type { LandRecord } from "./land.ts";
import { DEFAULT_DB as LEDGER_DB, Ledger } from "./ledger.ts";
import { DEFAULT_WORKTREES_DIR, resolveRepo } from "./runner.ts";
import { DEFAULT_DB as STORE_DB, Store } from "./store.ts";
import type { ThreadDb } from "./thread.ts";
import { oneLine, shellQuote } from "./weaver.ts";
import { parseDayCap, parseModelsAllowed, utcDay } from "./worker.ts";

/** Where the tick's lock lives, relative to the directory loom runs in. */
export const DEFAULT_TICK_DB = "var/tick.db";

/**
 * Where the threads live, relative to the directory loom runs in: the weaver's
 * file, because the thread record is its table. It is named here rather than
 * imported from `src/thread.ts`, which imports the weaver, which loads this
 * file for the `tick` verb; a constant that imports its way back here is a
 * cycle the module loader refuses.
 */
export const DEFAULT_THREADS_DB = "var/weaver.db";

/**
 * How long one tick may hold its lock. A pass that died holding it must not
 * stop every later pass, so the lock expires; a pass that is alive releases it
 * in `finally`, well inside this.
 */
export const DEFAULT_TICK_TTL_MS = 10 * 60 * 1000;

/**
 * The agent name a job the tick queues carries when `LOOM_AGENT` names none.
 * The name is a label the store records; the runner reads the harness from its
 * own environment and never from this.
 */
export const DEFAULT_AGENT = "agent";

/**
 * What a thread the tick opens may spend, in micro-USD, and how many attempts
 * it may have. An issue states neither and the deployment names neither, so a
 * thread opened here takes the budget a decision gives one (`test/decide.test.ts`):
 * five dollars, and the fix loop's two attempts.
 */
export const DEFAULT_THREAD_BUDGET_MICRO_USD = 5_000_000;
export const DEFAULT_THREAD_BUDGET_ATTEMPTS = MAX_FIX_ATTEMPTS;

/** A refusal a person can act on. The command exits 2. */
export class TickError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TickError";
  }
}

/**
 * A pass that stopped because the clone and the remote disagree about the base
 * branch (`JOB-base-current`). It is not a refusal a person can settle by
 * changing an argument: someone has to make the clone agree with the remote.
 * The commands that run the fetch exit 1 on it.
 */
export class BaseDivergedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseDivergedError";
  }
}

/* ------------------------------------------------------------------ *
 * The target.
 * ------------------------------------------------------------------ */

/** The name a target is known by: its repository's directory name, without `.git`. */
export function targetName(repo: string): string {
  const parts = resolve(repo).split("/").filter((part) => part !== "");
  const last = parts.at(-1) ?? "";
  return last.replace(/\.git$/, "");
}

/**
 * The commit on one of the target's branches, from the clone the tick reads.
 * `undefined` when the branch does not exist: a target with no `main` has no
 * commit for the view to land on.
 */
export function commitOf(repo: string, base: string): string | undefined {
  const ran = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], {
    cwd: repo,
    encoding: "utf8",
    env: gitEnv(),
  });
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/* ------------------------------------------------------------------ *
 * The lock: one row, taken in one transaction.
 * ------------------------------------------------------------------ */

/**
 * The tick lock. It is a file of its own rather than a row beside the threads,
 * so a tick writes no store it decides from: the thread store, the job store
 * and the ledger keep their bytes across a pass.
 *
 * The row is the lock; `token` only grows, so a pass that lost its lock can
 * tell it no longer holds it. Expiry is inclusive: at `until` the lock is
 * already free to take.
 */
export class TickLock {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(path: string = DEFAULT_TICK_DB): TickLock {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(
      `PRAGMA journal_mode = WAL;
       PRAGMA busy_timeout = 5000;
       CREATE TABLE IF NOT EXISTS tick_lock (
         target TEXT    PRIMARY KEY,
         holder TEXT,
         token  INTEGER NOT NULL,
         until  INTEGER NOT NULL
       );`,
    );
    return new TickLock(db);
  }

  close(): void {
    this.db.close();
  }

  /** Take the lock for `target`, or `null` when another pass holds it. */
  take(target: string, holder: string, ttlMs: number, now: number): number | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT holder, token, until FROM tick_lock WHERE target = ?")
        .get(target);
      if (row !== undefined && row.holder !== null && now < Number(row.until)) {
        this.db.exec("COMMIT");
        return null;
      }
      const token = row === undefined ? 1 : Number(row.token) + 1;
      this.db
        .prepare(
          `INSERT INTO tick_lock (target, holder, token, until) VALUES (?, ?, ?, ?)
           ON CONFLICT (target) DO UPDATE SET holder = excluded.holder,
             token = excluded.token, until = excluded.until`,
        )
        .run(target, holder, token, now + ttlMs);
      this.db.exec("COMMIT");
      return token;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth reporting.
      }
      throw error;
    }
  }

  /** Free the lock if `token` still holds it. A stale release changes nothing. */
  release(target: string, token: number): void {
    this.db
      .prepare("UPDATE tick_lock SET holder = NULL WHERE target = ? AND token = ?")
      .run(target, token);
  }

  /** Who holds the lock now, if anyone. */
  holder(target: string, now: number): string | null {
    const row = this.db
      .prepare("SELECT holder, until FROM tick_lock WHERE target = ?")
      .get(target);
    if (row === undefined || row.holder === null || now >= Number(row.until)) return null;
    return String(row.holder);
  }
}

/* ------------------------------------------------------------------ *
 * git.
 * ------------------------------------------------------------------ */

/**
 * Variables that point git at a repository. A tick run from inside a hook — the
 * commit hook, or the gate's own checks — inherits them, and they would send
 * every command here to the tree the hook is committing rather than to the
 * clone the tick reads.
 */
const REPO_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_QUARANTINE_PATH",
];

/** The environment a git command here runs with: this one, minus the pointers. */
function gitEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  for (const name of REPO_ENV) delete env[name];
  return env;
}

/* ------------------------------------------------------------------ *
 * The fetch.
 * ------------------------------------------------------------------ */

/** One git command in `repo`, as the fetch reads it. */
function gitIn(
  repo: string,
  args: readonly string[],
  timeout = 60_000,
): { status: number; stdout: string; stderr: string } {
  const ran = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: gitEnv(), timeout });
  return {
    status: ran.status ?? -1,
    stdout: ran.stdout ?? "",
    stderr: ran.stderr ?? "",
  };
}

/** Whether `repo` has a remote the fetch can read. A clone that names none is read as it stands. */
export function hasRemote(repo: string): boolean {
  const remotes = gitIn(repo, ["remote"]);
  if (remotes.status !== 0) {
    throw new TickError(`git remote in ${repo}: ${remotes.stderr.trim()}`);
  }
  return remotes.stdout.split("\n").some((line) => line.trim() !== "");
}

/**
 * Update the clone's base branch from the remote's, so the `base` a pass or an
 * approval reads is the one the remote holds (`JOB-base-current`).
 *
 * One fetch, naming the base branch and nothing else, into a ref of the
 * clone's own for that fetch, and the clone's branch of the same name moved to
 * it. Nothing is pruned and no refspec from the clone's configuration is used,
 * so a `job/` branch a worker is still running is left alone and the clone's
 * `remote.origin.fetch` setting makes no difference. The branch is moved rather
 * than fetched into, because a run's worktree has `base` checked out and git
 * refuses a fetch into a branch a worktree holds.
 *
 * The update is fast-forward only. A clone whose base branch holds a commit the
 * remote's branch lacks refuses with `BaseDivergedError`, naming both commits:
 * the clone is ahead of the remote, and a pass that read on would decide from a
 * `main` nobody else has.
 *
 * A clone with no remote has nothing to fetch and is not an error: a target on
 * this desk is the repository itself.
 */
export function fetchRemote(repo: string, base: string): void {
  if (!hasRemote(repo)) return;

  // The clone's `base` is a branch a run's worktree may have checked out —
  // `git worktree add -B job/<id> path base` checks it out in that worktree —
  // and git refuses a fetch into a branch a worktree has. So the remote's
  // branch is fetched into a ref of its own, and the clone's branch is moved to
  // it without checking out anything: fast-forward only, and the worktrees of
  // the jobs a pass has running are left as they are.
  const fetched = gitIn(
    repo,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-prune",
      "--no-write-fetch-head",
      "origin",
      `+refs/heads/${base}:refs/loom/fetch/${base}`,
    ],
    300_000,
  );
  if (fetched.status !== 0) {
    throw new TickError(
      `git fetch ${base} in ${repo}: ${fetched.stderr.trim() || `exit ${fetched.status}`}`,
    );
  }

  const remote = commitOf(repo, `refs/loom/fetch/${base}`);
  if (remote === undefined) return;
  const local = commitOf(repo, base);
  if (local === undefined) {
    // No branch in the clone yet: it takes the remote's, at no worktree.
    const created = gitIn(repo, ["branch", "--no-track", base, remote]);
    if (created.status !== 0) {
      throw new TickError(`git branch ${base} in ${repo}: ${created.stderr.trim()}`);
    }
    return;
  }
  // A clone's branch is either the ref the fetch wrote or a commit the remote
  // does not hold, so the two ranges tell the two apart.
  const behind = gitIn(repo, ["rev-list", "--count", `${local}..${remote}`]);
  const ahead = gitIn(repo, ["rev-list", "--count", `${remote}..${local}`]);
  if (behind.status !== 0 || ahead.status !== 0) {
    throw new TickError(`git rev-list in ${repo}: ${(behind.stderr || ahead.stderr).trim()}`);
  }
  if (Number(ahead.stdout.trim()) > 0) {
    throw new BaseDivergedError(
      `${repo}: ${base} holds ${local}, which the remote does not have (the remote's ${base} is ${remote}); fetch cannot fast-forward, so the pass stopped`,
    );
  }
  if (local === remote) return;
  const moved = gitIn(repo, ["update-ref", `refs/heads/${base}`, remote, local]);
  if (moved.status !== 0) {
    throw new TickError(
      `git update-ref refs/heads/${base} in ${repo}: ${moved.stderr.trim() || `exit ${moved.status}`}`,
    );
  }
}

/* ------------------------------------------------------------------ *
 * The view.
 * ------------------------------------------------------------------ */

export interface ViewInput {
  /** The target's clone: the repository the approved issues and `main` are read from. */
  repo: string;
  /** The target's name; the name its threads record. Default: the clone's directory. */
  target?: string;
  /** The branch `main` stands on. Default: `main`. */
  base?: string;
  /** The view's time. */
  now: number;
  env: NodeJS.ProcessEnv;
  /** The commit `base` holds. Default: read from the clone. */
  main?: string;
  /** The approved issues. Default: the issue of every thread still in the loop. */
  approved?: readonly ApprovedView[];
  threads: ThreadDb;
  jobs: Store;
  ledger: Ledger;
  /** The lander's record: every land it tried for this target. */
  lands?: LandDb;
  /** The worktrees on disk. Empty when none were read. */
  worktrees?: View["worktrees"];
}

/**
 * The model a thread opened for an approved issue runs.
 *
 * An issue states no model of its own, and the front matter's `model` is not
 * one: the view must hold a model the deployment allows, so a thread's model is
 * `LOOM_MODEL` when the issue is inside the allowed list, and otherwise the
 * first model the list allows. An issue whose model is not allowed would open a
 * thread that never starts (`mayStart`, `src/core/decide.ts`), so the list
 * decides and no thread is opened on a model the deployment cannot run.
 */
export function issueModel(allowed: readonly string[], deploymentModel: string | undefined): string {
  const named = deploymentModel?.trim() ?? "";
  if (named !== "" && allowed.includes(named)) return named;
  return allowed[0] ?? named;
}

/**
 * Open the thread for one issue the owner approved, in state `waiting`, as
 * `loom approve` does (`JOB-approve`). `src/approve.ts` is the command; this is
 * the one write it makes, so a caller without the command's checks — a test
 * that seeds the thread the tick reads — opens the same row.
 *
 * The budget and the attempts are the defaults a thread the tick opens takes
 * (`DEFAULT_THREAD_BUDGET_MICRO_USD`, `DEFAULT_THREAD_BUDGET_ATTEMPTS`).
 */
export function openApprovedThread(
  threads: ThreadDb,
  input: { target: string; issue: string; inputCommit: string; model: string; createdAt: number },
): Thread {
  const written = threads.create({
    target: input.target,
    issue: input.issue,
    inputCommit: input.inputCommit,
    model: input.model,
    budgetMicroUsd: DEFAULT_THREAD_BUDGET_MICRO_USD,
    budgetAttempts: DEFAULT_THREAD_BUDGET_ATTEMPTS,
    createdAt: input.createdAt,
  });
  if (!written.ok) throw new TickError(written.message);
  return written.thread;
}

/**
 * The threads the lander's record speaks for: every land tried for this
 * target, as `decide` reads them, so a candidate whose head the gate has
 * already refused on this `main` is not offered again.
 *
 * The record names a repository rather than a thread's target, so a record is
 * this target's when its repository's name is the target's name.
 *
 * The record keeps no head: it records the tree the checks saw and the commit a
 * land left, so a record answers `head` with nothing.
 */
export function landedHere(records: readonly LandRecord[], target: string): LandView[] {
  return records
    .filter((record) => targetName(record.repo) === target)
    .sort((a, b) => a.id - b.id)
    .map((record) => ({
      base: record.baseCommit ?? "",
      branch: record.branch,
      head: "",
      landed: record.outcome === "landed",
    }));
}

/**
 * The view one decision is made from, read from the stores and the
 * environment. It writes nothing.
 *
 * The day's spend is the ledger's rows for the UTC day of `now`; the day's cap
 * and the allowed models are the deployment's, read from `LOOM_DAY_CAP_USD` and
 * `LOOM_MODELS_ALLOWED` as a worker reads them. A cap that is unset or not a
 * cap is `0`: the tick starts nothing rather than starting without a limit. A
 * list that is unset is empty: no model is allowed, so no job is queued.
 *
 * The approved issues are the target's threads read from the store, so `main`
 * is needed only for the commit a land stands on, not for the list.
 */
export async function buildView(input: ViewInput): Promise<View> {
  const target = input.target ?? targetName(input.repo);
  const base = input.base ?? "main";
  const main = input.main ?? commitOf(input.repo, base);
  if (main === undefined) {
    throw new TickError(`${input.repo} has no ${base}: a tick needs the commit to decide on`);
  }

  const dayCapMicroUsd = parseDayCap(input.env.LOOM_DAY_CAP_USD) ?? 0;
  const models = parseModelsAllowed(input.env.LOOM_MODELS_ALLOWED);

  const threads = input.threads.all(target);
  // The approved issues are the threads still in the loop, read from the store
  // rather than from a scan of `main` (`JOB-approved-from-store`): a file with
  // an `approved:` line and no thread was never handed to loom, or was worked
  // before the tick existed, and is not opened a second time. An entry's commit
  // is its thread's input commit.
  const approved =
    input.approved ??
    new ThreadApproved({ target, threads, base }).approvedAt(input.repo, main).map(
      (issue: ThreadApprovedIssue): ApprovedView => ({
        id: issue.id,
        target,
        task: issue.task,
        blockedBy: issue.blockedBy,
        priority: issue.priority,
        commit: issue.commit,
        model: issue.model,
      }),
    );

  const view: View = {
    approved,
    threads,
    jobs: await input.jobs.jobs(),
    leases: await input.jobs.leases(),
    main,
    spentTodayMicroUsd: input.ledger.dayTotal(utcDay(input.now)).microUsd,
    dayCapMicroUsd,
    models,
  };
  if (input.lands !== undefined) view.lands = landedHere(input.lands.records(), target);
  if (input.worktrees !== undefined) view.worktrees = input.worktrees;
  return view;
}

/* ------------------------------------------------------------------ *
 * The candidate.
 * ------------------------------------------------------------------ */

/**
 * A thread whose live attempt ended `succeeded` names that attempt's candidate:
 * the branch and head the result recorded (0064), and the thread is a
 * `candidate`, which is the only state the gate is offered.
 *
 * The run writes the result and nothing else, so the move is the tick's, in one
 * transaction with its event, before the view is built. A run that ended red
 * left the thread `running` with no candidate, and nothing is written for it:
 * what a red attempt means is `decide`'s answer.
 */
async function settleCandidates(stores: Stores, now: number): Promise<void> {
  const jobs = new Map((await stores.jobs.jobs()).map((job) => [job.id, job]));
  for (const thread of stores.threads.all()) {
    if (thread.state !== "running" || thread.candidate !== null) continue;
    const last = thread.attempts.at(-1);
    const job = last === undefined ? undefined : jobs.get(last);
    const candidate = job?.candidate ?? null;
    if (job === undefined || job.state !== "succeeded" || candidate === null) continue;
    stores.threads.succeed(thread.target, thread.issue, now, candidate);
    chargeAttempt(stores, thread.target, thread.issue, job.id, now);
  }
}

/* ------------------------------------------------------------------ *
 * What a finished run cost.
 * ------------------------------------------------------------------ */

/**
 * Add a finished attempt's cost to its thread (`JOB-issue-spend`).
 *
 * The ledger holds the money: the runner writes one row for the run, under
 * `<job id>#<fence>`, and `jobTotal` is the sum of the job's rows. The thread's
 * `spent` is that sum, so this adds what the rows hold less what the thread's
 * attempts have already been charged. A pass that finds a finished run it has
 * already charged adds nothing, and the thread is written no second time.
 *
 * The thread may have ended in any state: a green run's settle makes it a
 * `candidate`, and a red one leaves it `running` with nothing to settle. A
 * thread that landed or was parked keeps the spend it recorded, and its next
 * pass charges nothing, because its attempts are no longer live.
 */
function chargeAttempt(
  stores: Stores,
  target: string,
  issue: string,
  job: string,
  now: number,
): void {
  const thread = stores.threads.get(target, issue);
  if (thread === undefined) return;
  if (!thread.attempts.includes(job)) return;
  const charged = thread.attempts.reduce((sum, attempt) => sum + stores.ledger.jobTotal(attempt), 0);
  const owed = charged - thread.spentMicroUsd;
  if (owed <= 0) return;
  stores.threads.charge(target, issue, now, owed);
}

/**
 * Every attempt whose run has finished and whose cost the thread has not yet
 * taken: the runs the ledger holds a row for, whatever state their thread is
 * in. It is what a pass does before the view is built, so `decide` reads the
 * spend of the run that just ended (`JOB-issue-spend`).
 *
 * The runs are the charge, not the action `decide` returns: an attempt's money
 * is what the ledger holds for it, and a pass that recorded the attempt as
 * finished has left it there. A red run leaves its job `failed`, and `decide`
 * is what gives its thread the next attempt; a green one is settled by
 * `settleCandidates`, which charges it there; a cancel or a reap stops an
 * attempt that may still write a row, and this reads that row on the pass
 * after. Each of them charges once, because `chargeAttempt` adds only what the
 * thread's attempts owe.
 */
async function chargeFinished(stores: Stores, now: number): Promise<void> {
  const jobs = new Map((await stores.jobs.jobs()).map((job) => [job.id, job]));
  for (const thread of stores.threads.all()) {
    const last = thread.attempts.at(-1);
    const job = last === undefined ? undefined : jobs.get(last);
    if (job === undefined || !isTerminal(job.state)) continue;
    chargeAttempt(stores, thread.target, thread.issue, job.id, now);
  }
}

/* ------------------------------------------------------------------ *
 * The line.
 * ------------------------------------------------------------------ */

/**
 * One line for one action: its kind, the target it is about, and the one
 * sentence a person reads. A `reap` names no target, so its line names only the
 * job. It is the whole of what the tick prints.
 */
export function actionLine(action: Action): string {
  const about = "target" in action ? ` ${action.target}` : "";
  return `${action.kind}${about}: ${action.reason}`;
}

/* ------------------------------------------------------------------ *
 * The pass.
 * ------------------------------------------------------------------ */

export interface TickDeps {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** Who holds the tick lock. Default: this process, by pid. */
  holder?: string;
  /** Where the lock lives. Default: `var/tick.db` under `cwd`. */
  lockPath?: string;
  /** Where the lander's record lives. Default: `var/land.db` under `cwd`. */
  landPath?: string;
  /**
   * The commit `base` holds. Default: read from the clone, after the fetch.
   *
   * It is the commit a pass decides on, so it names a commit rather than a
   * stand-in for one: a caller hands in the commit it just made on the clone's
   * `base`, and the pass reads that. The fetch still runs first (`JOB-base-current`),
   * so a test of the fetch itself leaves this out and reads the clone's branch.
   */
  main?: string;
  /**
   * Where a run's worktree lives, relative to `cwd` or absolute. Default:
   * `var/worktrees`, as the runner names it.
   */
  worktreesDir?: string;
  /**
   * The worktrees on disk. Default: the directories under `worktreesDir` that
   * are named after a job.
   */
  worktrees?: View["worktrees"];
  /** The forge a `land` goes through. Default: the local one, on this clone. */
  forge?: Forge;
  /**
   * What decides the pass, in place of `decide`. A caller that hands one in
   * names the actions the pass applies, so a pass can be read with nothing to
   * do or with one action the view would not give.
   */
  decide?: (view: View, now: number) => Action[];
}

export interface TickResult {
  /** False when another pass held the lock; the pass then did nothing. */
  ran: boolean;
  /** What `decide` returned, in the order it returned them. */
  actions: Action[];
}

/**
 * One pass: the lock, the fetch, the view, `decide`, and the lines.
 *
 * A tick writes no store it decides from. The only file it writes is its own
 * lock, which is taken and given back around the pass.
 */
export async function tick(argv: readonly string[], deps: TickDeps = {}): Promise<TickResult> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const now = (deps.now ?? Date.now)();
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));

  const flags = parseFlags(argv);
  const repoFlag = flags.get("repo");
  if (repoFlag === undefined) throw new TickError(TICK_USAGE);
  const base = flags.get("base") ?? "main";

  let repo: string;
  try {
    repo = resolveRepo(repoFlag, cwd);
  } catch (error) {
    throw new TickError(error instanceof Error ? error.message : String(error));
  }

  const lock = TickLock.open(deps.lockPath ?? resolve(cwd, DEFAULT_TICK_DB));
  const target = targetName(repo);
  const holder = deps.holder ?? `tick:${process.pid}`;
  const stores: Stores = {
    threads: await openThreads(resolve(cwd, DEFAULT_THREADS_DB)),
    jobs: Store.open(resolve(cwd, STORE_DB)),
    ledger: Ledger.open(resolve(cwd, LEDGER_DB)),
  };
  try {
    const token = lock.take(target, holder, DEFAULT_TICK_TTL_MS, now);
    if (token === null) return { ran: false, actions: [] };
    try {
      fetchRemote(repo, base);
      const landPath = deps.landPath ?? resolve(cwd, DEFAULT_LAND_DB);
      const lands = openLands(landPath);
      try {
        const worktreesDir = deps.worktreesDir ?? resolve(cwd, DEFAULT_WORKTREES_DIR);
        await settleCandidates(stores, now);
        await chargeFinished(stores, now);
        const view = await buildView({
          repo,
          target,
          base,
          now,
          env,
          ...(deps.main === undefined ? {} : { main: deps.main }),
          ...(deps.worktrees === undefined
            ? { worktrees: worktreesOnDisk(worktreesDir) }
            : { worktrees: deps.worktrees }),
          ...(lands === undefined ? {} : { lands }),
          ...stores,
        });
        const forge =
          deps.forge ??
          (await buildForge({
            repo,
            base,
            env,
            cwd,
            now: () => now,
            db: landPath,
            holder: `${holder} land`,
          }));
        const actions = (deps.decide ?? decide)(view, now);
        for (const action of actions) {
          out(actionLine(action));
          await applyAction(action, {
            repo,
            base,
            now,
            env,
            cwd,
            threads: stores.threads,
            jobs: stores.jobs,
            ledger: stores.ledger,
            forge,
            worktreesDir,
            // Read again here, not from the view: an earlier action in this pass
            // may have landed a thread, and `decide` offers no land to a thread
            // it saw still running, but it saw every worktree that was there.
            worktrees: () => worktreesOnDisk(worktreesDir),
            out,
            err,
          });
        }
        return { ran: true, actions };
      } finally {
        lands?.close();
      }
    } finally {
      lock.release(target, token);
    }
  } finally {
    lock.close();
    stores.ledger.close();
    stores.jobs.close();
    stores.threads.close();
  }
}

/**
 * The forge a pass offers its candidates to, chosen by the target repository.
 *
 * The choice is `.loom/forge` at the base branch's commit (`GATE-forge-choice`),
 * read here and never from a job's branch or the working tree. A repository
 * with no such file uses the local merge step. A file with any other word
 * throws a `TickError` before the pass applies a single action, so a mistyped
 * choice stops the pass instead of being read as the default.
 *
 * The GitHub adapter is loaded only when the file names it, so a repository
 * that lands locally never loads it.
 */
export async function buildForge(input: {
  repo: string;
  base: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  now: () => number;
  db: string;
  holder: string;
}): Promise<Forge> {
  const commit = commitOf(input.repo, input.base);
  if (commit === undefined) {
    throw new TickError(`${input.repo} has no ${input.base}: a tick reads ${FORGE_PATH} there`);
  }
  let choice: string;
  try {
    choice = forgeChoice(input.repo, commit, input.env);
  } catch (error) {
    throw new TickError(error instanceof Error ? error.message : String(error));
  }
  if (choice === "github") {
    const { GitHubForge } = await import("./forge-github.ts");
    return new GitHubForge({ env: input.env });
  }
  return new LocalForge({
    cwd: input.cwd,
    env: input.env,
    now: input.now,
    db: input.db,
    holder: input.holder,
  });
}

/**
 * The thread record, loaded where a pass needs it. `src/thread.ts` imports the
 * weaver, so a pass that read it at load time would close the three-file circle
 * `weaver` → `tick` → `thread` → `weaver`.
 */
async function openThreads(path: string): Promise<ThreadDb> {
  const { ThreadDb: Open } = await import("./thread.ts");
  return Open.open(path);
}

/**
 * The three stores one view is read from; a pass writes the threads and the
 * jobs. The thread record and the job store stand on different files, so a
 * write to both is two transactions: one per store, the thread's move in the
 * first and the job in the second.
 */
interface Stores {
  threads: ThreadDb;
  jobs: Store;
  ledger: Ledger;
}

/* ------------------------------------------------------------------ *
 * The actions the tick applies.
 * ------------------------------------------------------------------ */

/** What applying one action needs: the target, and the stores it writes. */
export interface ApplyContext {
  /** The target's clone: where a first attempt's brief is read from. */
  repo: string;
  /** The branch a queued job stands on. */
  base: string;
  now: number;
  env: NodeJS.ProcessEnv;
  /** The directory loom runs in: a next attempt's task is written under it. */
  cwd: string;
  threads: ThreadDb;
  jobs: Store;
  /** The forge a `land` goes through. A context that names none applies no land. */
  forge?: Forge;
  /** Where a landed thread's worktrees live. Default: `var/worktrees` under `cwd`. */
  worktreesDir?: string;
  /**
   * The worktrees on disk, read when a `remove-worktree` runs. A pass applies
   * its actions in order, so one that lands a thread leaves a worktree a later
   * removal takes away, and the view the pass decided from was read before it.
   */
  worktrees?: () => readonly { job: string; path: string }[];
  /**
   * The cost ledger, read when an attempt ends. A context that names none
   * records no spend, so the thread keeps the total it had.
   */
  ledger?: Pick<Ledger, "jobTotal">;
  /** Where a failed `notify`, or a refused `remove-worktree`, is written. */
  err?: (line: string) => void;
  /** Where a line about an answer that is neither a landing nor a refusal goes. */
  out?: (line: string) => void;
}

/**
 * Apply one action `decide` returned, in its own transaction. `open-thread`,
 * `enqueue`, `cancel`, `reap`, `park`, `land`, `remove-worktree` and `notify`
 * are the kinds the tick applies.
 *
 * A write the store refuses — a thread that appeared between the view and the
 * write, an attempt the thread's budget or a live job refuses, a job or a lease
 * that ended between the view and the write — is not an error: the action was
 * stale by the time it ran, and the next pass sees whatever the store holds.
 */
export async function applyAction(action: Action, context: ApplyContext): Promise<void> {
  switch (action.kind) {
    case "open-thread":
      context.threads.create({
        target: action.target,
        issue: action.issue,
        inputCommit: action.inputCommit,
        model: action.model,
        budgetMicroUsd: DEFAULT_THREAD_BUDGET_MICRO_USD,
        budgetAttempts: DEFAULT_THREAD_BUDGET_ATTEMPTS,
        createdAt: context.now,
      });
      return;
    case "enqueue":
      await enqueueAttempt(action, context);
      return;
    case "cancel":
      await cancelAttempt(action, context);
      return;
    case "reap":
      await reapLease(action, context);
      return;
    case "park":
      parkThread(action, context);
      return;
    case "land":
      await landCandidate(action, context);
      return;
    case "remove-worktree":
      await removeWorktree(action, context);
      return;
    case "notify":
      notifyOwner(action, context);
      return;
    default:
      return;
  }
}

/**
 * A `land`: the thread's candidate goes to the gate at the head the run
 * recorded, and the thread moves by what the gate says.
 *
 * A land that happened moves the thread to `landed` with the commit the gate
 * pushed. A refusal moves it back to `ready` with the gate's reason when the
 * candidate can settle it (`src/core/decide.ts` reads the same list); any other
 * refusal leaves the thread a `candidate`, so the next pass asks the gate
 * again rather than repeating the work.
 *
 * A forge that answers `pending` has not judged the candidate yet — a hosted
 * site is still running its checks. That answer uses no attempt and writes no
 * land record, so the thread stays the `candidate` it is and the next pass
 * offers the same one; a line says which pull request it is waiting on.
 *
 * A context that names no forge applies no land: the action printed, and the
 * thread keeps the state it had.
 */
async function landCandidate(
  action: Extract<Action, { kind: "land" }>,
  context: ApplyContext,
): Promise<void> {
  const forge = context.forge;
  if (forge === undefined) return;
  const thread = context.threads.get(action.target, action.issue);
  if (thread === undefined || thread.state !== "candidate" || thread.candidate === null) return;
  // The head the gate tests is the one the run recorded (0064), not whatever
  // the branch points at by the time the lander arrives.
  const candidate: Candidate = {
    repo: context.repo,
    branch: thread.candidate.branch,
    base: context.base,
  };
  // The gate reads the branch from the remote, so the candidate is pushed to
  // it first, as the weaver does (`src/weaver.ts`).
  try {
    await forge.submit(candidate);
  } catch (error) {
    context.err?.(
      `loom weaver tick: ${oneLine(`${candidate.branch} was not submitted: ${error instanceof Error ? error.message : String(error)}`)}`,
    );
    return;
  }
  const outcome = await forge.land(candidate);
  if (outcome.landed) {
    const landedCommit =
      outcome.result?.landed === true ? outcome.result.landedCommit : thread.candidate.head;
    context.threads.land(action.target, action.issue, context.now, landedCommit);
    return;
  }
  if (outcome.pending === true) {
    context.out?.(oneLine(`${candidate.branch} is waiting on ${outcome.detail ?? "the gate"}`));
    return;
  }
  // A refusal the candidate can settle is `decide`'s to answer: it reads the
  // reason and gives the next attempt. Every other refusal — a lock, a moved
  // base, a missing branch — leaves the thread the `candidate` it is, and the
  // next pass asks the gate again rather than repeating the work.
  const reason = outcome.reason ?? "the gate refused the candidate";
  if (RETRYABLE_REFUSALS.includes(reason)) {
    context.threads.retry(action.target, action.issue, context.now, reason);
  }
}

/**
 * The gate's refusals that are the candidate's own account, and so the next
 * attempt's: red checks and a policy diff. `src/core/decide.ts` reads the same
 * list to start the next attempt, so the two agree on what a retry is.
 */
const RETRYABLE_REFUSALS: readonly string[] = ["checks-failed", "policy"];

/**
 * A `remove-worktree`: a landed thread's attempts leave the clone. The
 * worktree goes, the `job/` branch each attempt committed on goes with it, and
 * the branch leaves the remote too, because the gate pushed it there before it
 * landed. The log and the ledger row stay: they are the record of the run, and
 * the thread is the record of the work.
 *
 * The action names one attempt; the removal is the thread's, because a thread
 * that landed is done with every attempt it made. `decide` offers one action
 * per worktree it finds, so the second one finds its worktree gone.
 *
 * A worktree or a branch that is already gone is nothing to do, so a pass that
 * died halfway is completed by the next one — on the remote as well, where a
 * branch the remote does not have counts as deleted. A git refusal is a line on
 * the error stream and the pass goes on; the next pass asks again.
 *
 * Only a thread that landed leaves the remote: the non-goal is a branch of a
 * thread that has not, whose attempts are still the candidate's.
 */
async function removeWorktree(
  action: Extract<Action, { kind: "remove-worktree" }>,
  context: ApplyContext,
): Promise<void> {
  const thread = context.threads.get(action.target, action.issue);
  if (thread === undefined || thread.attempts.length === 0) return;
  const landed = thread.state === "landed";
  const dir = context.worktreesDir ?? resolve(context.cwd, DEFAULT_WORKTREES_DIR);
  // The paths as they are now: the action names the one the view saw.
  const onDisk = new Map((context.worktrees?.() ?? []).map((found) => [found.job, found.path]));
  for (const job of thread.attempts) {
    const path = onDisk.get(job) ?? (job === action.job ? action.path : join(dir, job));
    const removed = git(context.repo, ["worktree", "remove", "--force", path]);
    if (removed.status !== 0) {
      // A worktree git does not know, or one already removed: the directory is
      // still ours to delete.
      git(context.repo, ["worktree", "prune"]);
    }
    const deleted = git(context.repo, ["branch", "-D", `job/${job}`]);
    // The branch is there and git refused: a line, and the next pass asks again.
    const still = git(context.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/job/${job}`]);
    if (deleted.status !== 0 && still.status === 0) {
      context.err?.(
        `loom weaver tick: ${oneLine(`job/${job} was not removed: ${deleted.stderr.trim()}`)}`,
      );
    }
    if (!landed || context.forge === undefined) continue;
    // The gate pushed the branch before it landed, so the remote holds it. A
    // refusal is a line like the clone's, and the next pass asks again.
    try {
      await context.forge.remove({ repo: context.repo, branch: `job/${job}`, base: context.base });
    } catch (error) {
      context.err?.(
        `loom weaver tick: ${oneLine(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }
}

/** One git command in the clone, its output read; never throws for a refusal. */
function git(
  cwd: string,
  args: readonly string[],
): { status: number; stdout: string; stderr: string } {
  const ran = spawnSync("git", [...args], { cwd, encoding: "utf8", env: gitEnv() });
  return {
    status: ran.status ?? -1,
    stdout: ran.stdout ?? "",
    stderr: ran.stderr ?? ran.error?.message ?? "",
  };
}

/**
 * The worktrees on disk: every directory under `dir` that a run made. The
 * runner names one after the job it runs (`var/worktrees/<id>`), so the
 * directory's name is the job id, and `decide` reads it as one.
 *
 * A directory whose name is not a job of any thread is offered too, and the
 * thread that names no such job ignores it. Reading the disk is the caller's
 * job here; the core is given the list.
 */
export function worktreesOnDisk(dir: string): { job: string; path: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ job: entry.name, path: join(dir, entry.name) }))
    .sort((a, b) => (a.job < b.job ? -1 : a.job > b.job ? 1 : 0));
}

/**
 * A `park`: the thread stops where the action says, with its reason, and the
 * transition is the one write — one transaction, one `thread_events` row.
 *
 * The store refuses a park of a landed thread, or of one already parked, and
 * that refusal is not an error: the action was stale by the time it ran, and
 * the thread keeps the state the store gave it.
 */
function parkThread(action: Extract<Action, { kind: "park" }>, context: ApplyContext): void {
  context.threads.park(action.target, action.issue, context.now, action.reason);
}

/**
 * A `notify`: the owner hears about an issue on this target through
 * `NOTIFY_CMD`, when the deployment sets one, as the weaver's close does today.
 *
 * The sentence names the issue and the target, so a person reading it knows
 * which brief the tick is about, and then the action's own reason. The command
 * is trusted configuration and the sentence is quoted, so it cannot become
 * shell syntax. A command that fails is a line on the error stream: the tick
 * records nothing here, because there is no row a notification belongs to.
 */
function notifyOwner(action: Extract<Action, { kind: "notify" }>, context: ApplyContext): void {
  const command = context.env.NOTIFY_CMD?.trim();
  if (command === undefined || command === "") return;
  const text = oneLine(`${action.issue} on ${action.target}: ${action.reason}`);
  const ran = spawnSync(`${command} ${shellQuote(text)}`, [], {
    cwd: context.cwd,
    env: context.env,
    shell: true,
    encoding: "utf8",
    timeout: 30_000,
  });
  if (ran.error !== undefined || ran.status !== 0) {
    const why = ran.error?.message ?? `exit ${ran.status ?? "none"}: ${ran.stderr.trim()}`;
    context.err?.(`loom weaver tick: ${oneLine(`NOTIFY_CMD failed: ${why}`)}`);
  }
}

/**
 * The thread's move for an attempt that ends outside the run's own result: a
 * `cancel` that took the job away and a `reap` that took its lease back.
 *
 * A `running` thread whose last attempt names that job no longer has that
 * attempt live — the run can no longer write its result, because the fence
 * moved — so the thread goes back to `ready` with the action's reason, and the
 * next pass starts the next attempt. Any other thread is left to the
 * transition's own refusal; a thread that ended its attempt itself keeps the
 * state its result gave it.
 */
function endAttempt(
  context: ApplyContext,
  target: string,
  issue: string,
  job: string,
  reason: string,
): void {
  const thread = context.threads.get(target, issue);
  if (thread === undefined || thread.state !== "running") return;
  if (thread.attempts.at(-1) !== job) return;
  endWithSpend(context, target, issue, reason);
}

/**
 * The thread's `fail`, carrying what the attempt cost.
 *
 * The cost is the ledger's sum for the thread's attempts less what the thread
 * has already recorded (`JOB-issue-spend`). An attempt the ledger has no row
 * for — a claim that never started a run — adds nothing, and a context with no
 * ledger records the total it has.
 */
function endWithSpend(
  context: ApplyContext,
  target: string,
  issue: string,
  reason: string,
): void {
  const thread = context.threads.get(target, issue);
  if (thread === undefined) return;
  const ledger = context.ledger;
  const charged =
    ledger === undefined
      ? thread.spentMicroUsd
      : thread.attempts.reduce((sum, attempt) => sum + ledger.jobTotal(attempt), 0);
  const owed = ledger === undefined ? 0 : charged - thread.spentMicroUsd;
  context.threads.fail(target, issue, context.now, reason, owed > 0 ? owed : 0);
}

/**
 * A `cancel`: the job is taken away first, and only a job that was live moves
 * its thread.
 *
 * The order is the fence's: the store's `cancel` advances the fence and removes
 * the lease, which is what makes the holder's next write and its result
 * refused. The thread moves after it, and only when the job moved: a job the
 * run had already finished leaves the thread where the result put it, and a job
 * that never existed is nothing to record.
 */
async function cancelAttempt(
  action: Extract<Action, { kind: "cancel" }>,
  context: ApplyContext,
): Promise<void> {
  const cancelled = await context.jobs.cancel(action.job, action.reason, context.now);
  if (cancelled.kind !== "cancelled") return;
  endAttempt(context, action.target, action.issue, action.job, action.reason);
}

/**
 * A `reap`: the store takes back every expired lease in one transaction, which
 * advances the fence of each job it takes, so the holder's next hold and result
 * are refused. The action names one of them, and the thread that names the job
 * is the one this moves.
 *
 * The lease the tick read is the one `decide` reaped, so the store's query
 * reaches the same job; a store that no longer holds it — a hold kept it alive,
 * or the job ended — reaps nothing here, and the thread settles by its own
 * result or by the next pass.
 */
async function reapLease(
  action: Extract<Action, { kind: "reap" }>,
  context: ApplyContext,
): Promise<void> {
  await context.jobs.reap(context.now);
  for (const thread of context.threads.all()) {
    endAttempt(context, thread.target, thread.issue, action.job, action.reason);
  }
}

/**
 * One attempt: the thread moves to `running` and the job is queued, and the two
 * commit together or not at all. A first attempt takes the thread's input
 * commit, so the run reads the brief the owner approved (`JOB-input-commit`);
 * a later attempt names none, because its task is a file loom writes outside
 * the repository (`JOB-next-attempt-input`). The job takes the action's model,
 * which `decide` read from the thread (`JOB-model`).
 */
async function enqueueAttempt(
  action: Extract<Action, { kind: "enqueue" }>,
  context: ApplyContext,
): Promise<void> {
  const thread = context.threads.get(action.target, action.issue);
  // A thread `decide` has just opened is `waiting`, and `start` moves only a
  // `ready` one. The move is the same transition a person's `make-ready` makes;
  // a thread in any other state is left to the transition's own refusal.
  if (thread !== undefined && thread.state === "waiting") {
    context.threads.makeReady(action.target, action.issue, context.now);
  }
  // A job already written under this id would be the same attempt: the store's
  // `enqueue` is idempotent, and the thread names it at most once.
  if ((await context.jobs.job(action.job)) !== undefined) return;
  const started = context.threads.start(
    action.target,
    action.issue,
    context.now,
    action.job,
    action.model,
  );
  if (!started.ok) return;
  // `start` clears the thread's reason, and a next attempt's task is what the
  // previous one ended with, so the task is read from the thread as it stood
  // before the move.
  const task = taskFor(action, thread ?? started.thread, context);
  try {
    await context.jobs.transaction(async (tx) => {
      await tx.enqueue({
        id: action.job,
        source: `tick:${action.target}`,
        repo: context.repo,
        base: context.base,
        task,
        inputCommit: started.thread.attempts.length === 1 ? started.thread.inputCommit : null,
        model: action.model,
        agent: context.env.LOOM_AGENT?.trim() || DEFAULT_AGENT,
        createdAt: context.now,
      });
    });
  } catch (error) {
    // The job did not commit, so the thread must not have moved either. The
    // undo is the transition back to `ready`; the run never happened.
    context.threads.fail(action.target, action.issue, context.now, "the job was not queued");
    throw error;
  }
}

/**
 * The task an attempt reads: the issue's file in the repository for a first
 * attempt, and `fixTaskText`'s own text for a next one, written under the
 * directory the fix loop writes its tasks to.
 */
function taskFor(
  action: Extract<Action, { kind: "enqueue" }>,
  thread: Thread,
  context: ApplyContext,
): string {
  const attempt = thread.attempts.length + 1;
  if (attempt <= 1) {
    // A path inside the repository, read from the commit the run names.
    return `plan/issues/${action.issue}.md`;
  }
  const failure: Failure = {
    issue: action.issue,
    branch: `job/${action.issue}`,
    head: thread.candidate?.head ?? "",
    command: "the previous attempt",
    // What the previous attempt ended with: the run's own line, or the gate's
    // refusal the thread carries after a retry. The tick's reason is not the
    // attempt's, and the task does not claim it is.
    output: thread.reason ?? "",
  };
  const issueText = readIssue(context.repo, action.issue, thread.inputCommit, context.env);
  const path = taskPathFor(context.cwd, action.job);
  mkdirSync(resolve(context.cwd, FIX_TASKS_DIR), { recursive: true });
  writeFileSync(path, fixTaskText(failure, issueText, attempt), "utf8");
  return path;
}

/** The brief's text at `commit`, or nothing when it cannot be read there. */
function readIssue(repo: string, issue: string, commit: string, env: NodeJS.ProcessEnv): string {
  const ran = spawnSync("git", ["show", `${commit}:plan/issues/${issue}.md`], {
    cwd: repo,
    encoding: "utf8",
    env,
  });
  return ran.status === 0 ? ran.stdout : "";
}

/** The lander's record, read only; the file is made when it is absent. */
function openLands(path: string): LandDb | undefined {
  return existsSync(path) ? LandDb.open(path) : undefined;
}

/* ------------------------------------------------------------------ *
 * The command line.
 * ------------------------------------------------------------------ */

export const TICK_USAGE = "usage: loom weaver tick --repo=NAME [--base=main]";

/** `--flag=value` or `--flag value`; `repo` and `base` are the only flags here. */
function parseFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) throw new TickError(TICK_USAGE);
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (name !== "repo" && name !== "base") throw new TickError(`unknown flag --${name}`);
    let value: string | undefined;
    if (eq !== -1) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) {
      throw new TickError(`--${name} needs a value`);
    }
    flags.set(name, value);
  }
  return flags;
}

/**
 * `loom weaver tick`: exit 0 for a pass, a held lock, or nothing to do; 1 when
 * the clone's base branch cannot fast-forward to the remote's (`JOB-base-current`);
 * and 2 on a refusal.
 */
export async function tickCommand(argv: readonly string[], deps: TickDeps = {}): Promise<number> {
  const err = deps.err ?? ((line: string) => console.error(line));
  try {
    await tick(argv, deps);
    return 0;
  } catch (error) {
    err(`loom weaver tick: ${error instanceof Error ? error.message : String(error)}`);
    return error instanceof BaseDivergedError ? 1 : 2;
  }
}
