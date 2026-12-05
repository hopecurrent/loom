// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * `loom approve`: hand loom one approved issue.
 *
 * Loom finds work by scanning `plan/issues` at `main`'s commit
 * (`src/approved.ts`). This verb is the other way in: it names one file, reads
 * it at one commit, and opens one thread for it, in `waiting`, with that commit
 * as the thread's input commit. The reading is the approved adapter's, so the
 * working tree is never read: an uncommitted `approved:` line approves nothing.
 *
 * The row it writes is the one the tick's `open-thread` writes (`src/tick.ts`):
 * the model the deployment allows, and the thread's default budgets. The thread
 * store is the one place it writes, and a refused call writes no row: every
 * refusal happens before `create`.
 *
 * `loom withdraw` is the other half (0092): it parks one thread, with the
 * owner's reason, through the store's own `park` transition. It refuses a
 * thread loom does not hold, one that landed, and one a run is working on.
 *
 * `loom resume` starts a stopped thread again (0100): `parked` → `ready`, through
 * the store's own `release` transition. It refuses a thread that is not parked,
 * and one the owner withdrew, because that issue's approval is not loom's to
 * give back.
 */

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { FrontMatterApproved } from "./approved.ts";
import type { ApprovedIssue } from "./approved.ts";
import { resolveRepo } from "./runner.ts";
import {
  BaseDivergedError,
  DEFAULT_THREAD_BUDGET_ATTEMPTS,
  DEFAULT_THREAD_BUDGET_MICRO_USD,
  DEFAULT_THREADS_DB,
  fetchRemote,
  issueModel,
  targetName,
  TickError,
} from "./tick.ts";
import { NO_LONGER_APPROVED } from "./core/index.ts";
import type { Thread } from "./core/index.ts";
import type { ThreadDb, ThreadWrite } from "./thread.ts";
import { parseModelsAllowed } from "./worker.ts";

export const APPROVE_USAGE = "usage: loom approve --repo=NAME --issue=PATH [--base=main]";

/** A refusal a person can act on: the command exits 1 and names the cause. */
export class ApproveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApproveError";
  }
}

/**
 * Variables that point git at a repository. `loom approve` may run from inside
 * a hook, and they would send `git show` to the wrong tree.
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

function git(
  repo: string,
  args: readonly string[],
  source: NodeJS.ProcessEnv,
): { status: number; stdout: string } {
  const env: NodeJS.ProcessEnv = { ...source, GIT_TERMINAL_PROMPT: "0" };
  for (const name of REPO_ENV) delete env[name];
  const ran = spawnSync("git", args, { cwd: repo, encoding: "utf8", env });
  return { status: ran.status ?? -1, stdout: ran.stdout };
}

/** The commit `ref` names, or undefined. */
function commitOf(repo: string, ref: string, env: NodeJS.ProcessEnv): string | undefined {
  const ran = git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], env);
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/** The file's text at `commit`, or undefined when git does not hold it. */
function fileAt(
  repo: string,
  commit: string,
  path: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const ran = git(repo, ["show", `${commit}:${path}`], env);
  return ran.status === 0 ? ran.stdout : undefined;
}

/** The path as the issues adapter names it: relative, without a leading `./`. */
function relative(path: string): string {
  return path.replace(/^(\.\/)+/, "");
}

/** One issue, as the adapter read it at one commit. */
export interface ApprovedFile {
  /** The commit the file was read at: the thread's input commit. */
  commit: string;
  /** The issue, as its front matter states it. */
  issue: ApprovedIssue;
}

/**
 * Read one issue at `base`'s commit, or refuse.
 *
 * A file the commit does not hold is refused; so is one whose front matter
 * holds no `approved:` date there, including one the adapter read and found a
 * date it cannot use.
 */
export function readApproved(
  repo: string,
  path: string,
  base: string,
  env: NodeJS.ProcessEnv,
): ApprovedFile {
  const commit = commitOf(repo, base, env);
  if (commit === undefined) {
    throw new ApproveError(`${repo} has no ${base}: an approval is read from its commit`);
  }
  const wanted = relative(path);
  const text = fileAt(repo, commit, wanted, env);
  if (text === undefined) {
    throw new ApproveError(`${wanted}: not in ${base} at ${commit}`);
  }

  const answer = new FrontMatterApproved({ base }).read(repo);
  for (const problem of answer.problems) {
    if (problem.file === wanted) throw new ApproveError(`${wanted}: ${problem.problem}`);
  }
  const issue = answer.issues.find((candidate) => candidate.task === wanted);
  if (issue === undefined) {
    throw new ApproveError(`${wanted}: no approved: date at ${base}, so it is not approved`);
  }
  return { commit, issue };
}

export interface ApproveInput {
  /** The target's clone. */
  repo: string;
  /** The file, relative to the repository. */
  issue: string;
  /** The branch the approval is read from. */
  base: string;
  env: NodeJS.ProcessEnv;
  now: number;
  threads: ThreadDb;
}

/** What `approve` opened. */
export interface Approved {
  target: string;
  issue: string;
  /** The commit the file was read at: the thread's input commit. */
  commit: string;
  state: "waiting";
}

/**
 * Open the thread for one issue, or refuse and write nothing.
 *
 * A thread that already exists for the target and issue is refused, and so is
 * an issue whose `blocked-by` id has no thread in the store: a thread that
 * waits on an id loom does not hold never starts, so the call that would open
 * it says so, and names the id.
 */
export function approve(input: ApproveInput): Approved {
  const target = targetName(input.repo);
  const read = readApproved(input.repo, input.issue, input.base, input.env);
  const issue = read.issue;

  if (input.threads.get(target, issue.id) !== undefined) {
    throw new ApproveError(`a thread for ${issue.id} on ${target} already exists`);
  }
  for (const id of issue.blockedBy) {
    if (input.threads.get(target, id) === undefined) {
      throw new ApproveError(
        `${issue.id} is blocked by ${id}, and ${target} has no thread for ${id}`,
      );
    }
  }

  const model = issueModel(
    parseModelsAllowed(input.env.LOOM_MODELS_ALLOWED),
    input.env.LOOM_MODEL,
  );
  const wrote = input.threads.create({
    target,
    issue: issue.id,
    inputCommit: read.commit,
    model,
    budgetMicroUsd: DEFAULT_THREAD_BUDGET_MICRO_USD,
    budgetAttempts: DEFAULT_THREAD_BUDGET_ATTEMPTS,
    createdAt: input.now,
  });
  if (!wrote.ok) throw new ApproveError(wrote.message);
  return { target, issue: issue.id, commit: read.commit, state: "waiting" };
}

/* ------------------------------------------------------------------ *
 * The command line
 * ------------------------------------------------------------------ */

export interface ApproveDeps {
  /** The directory loom runs in: where `--repo=NAME` resolves and the store lives. */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/** One line for a thread `approve` opened: its target, issue, commit, and state. */
export function approveLine(opened: Approved): string {
  return `approve ${opened.target}: ${opened.issue} at ${opened.commit}, ${opened.state}`;
}

/**
 * `loom approve --repo=NAME --issue=PATH [--base=main]`: exit 0 with one line
 * for the thread it opened, 1 with the cause when it refuses, 2 on misuse.
 *
 * The clone's `base` is updated from the remote before the issue is read, with
 * the fetch a pass uses (`JOB-base-current`): an issue the owner approved on
 * the remote is one an approval can find without a hand on the clone.
 *
 * The thread record is loaded here, not at this file's top: `src/thread.ts`
 * imports the weaver, so loading it with this module would close the circle
 * `tick` → `approve` → `thread` → `weaver`.
 */
export async function approveCommand(argv: readonly string[], deps: ApproveDeps = {}): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));

  const flags: Record<string, string> = {};
  for (const arg of argv) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match?.[1] === undefined || match[2] === undefined) {
      err(APPROVE_USAGE);
      return 2;
    }
    flags[match[1]] = match[2];
  }
  const repoFlag = flags.repo;
  const issue = flags.issue;
  if (repoFlag === undefined || repoFlag === "" || issue === undefined || relative(issue) === "") {
    err(APPROVE_USAGE);
    return 2;
  }
  const base = flags.base ?? "main";

  let repo: string;
  try {
    repo = resolveRepo(repoFlag, cwd);
  } catch (error) {
    err(`loom approve: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  try {
    fetchRemote(repo, base);
  } catch (error) {
    if (error instanceof TickError || error instanceof BaseDivergedError) {
      err(`loom approve: ${error.message}`);
      return 1;
    }
    throw error;
  }

  const { ThreadDb: Open } = await import("./thread.ts");
  const threads = Open.open(resolve(cwd, DEFAULT_THREADS_DB));
  try {
    const opened = approve({
      repo,
      issue,
      base,
      env,
      now: (deps.now ?? Date.now)(),
      threads,
    });
    out(approveLine(opened));
    return 0;
  } catch (error) {
    if (error instanceof ApproveError) {
      err(`loom approve: ${error.message}`);
      return 1;
    }
    throw error;
  } finally {
    threads.close();
  }
}

/* ------------------------------------------------------------------ *
 * `loom withdraw`: take the approval back before it lands (0092).
 * ------------------------------------------------------------------ */

export const WITHDRAW_USAGE =
  "usage: loom withdraw --repo=NAME --issue=ID --reason=TEXT";

/**
 * The sentence a withdrawal adds to the reason the owner gave, so a parked
 * thread whose approval was taken back is one `decide` can name without
 * reading anything but the thread (`NO_LONGER_APPROVED`, `src/core/decide.ts`).
 */
const WITHDRAWN = "is no longer approved";

/** The one line a withdrawal writes on the thread it parks. */
export function withdrawReason(issue: string, reason: string): string {
  return `${issue} ${WITHDRAWN}: ${reason.trim()}`;
}

/** What `withdraw` parked. */
export interface Withdrawn {
  target: string;
  issue: string;
  /** The reason the thread now carries. */
  reason: string;
}

/** The transitions one withdrawal reads, and the one it writes. */
export interface WithdrawStore {
  get(target: string, issue: string): Thread | undefined;
  park(target: string, issue: string, now: number, reason: string): ThreadWrite;
}

export interface WithdrawInput {
  target: string;
  issue: string;
  reason: string;
  now: number;
  threads: WithdrawStore;
}

/**
 * Park the thread for one issue, or refuse and write nothing.
 *
 * A thread loom does not hold, one that landed, and one a run is working on
 * are all refused: the first two cannot be moved, and the third is a job the
 * owner cancels before the thread stops. The park itself is the store's own
 * transition, so the row and its `thread_events` row commit together.
 */
export function withdraw(input: WithdrawInput): Withdrawn {
  const { target, issue } = input;
  if (input.reason.trim() === "") {
    throw new ApproveError("a withdrawal names its reason");
  }
  const thread = input.threads.get(target, issue);
  if (thread === undefined) {
    throw new ApproveError(`no thread for ${issue} on ${target}`);
  }
  if (thread.state === "landed") {
    throw new ApproveError(
      `${issue} landed at ${thread.landedCommit ?? "an unknown commit"}; a withdrawal takes back only work that has not landed`,
    );
  }
  if (thread.state === "running") {
    throw new ApproveError(
      `${issue} is running; cancel the job first, with loom cancel, then withdraw`,
    );
  }
  const reason = withdrawReason(issue, input.reason);
  const wrote = input.threads.park(target, issue, input.now, reason);
  if (!wrote.ok) throw new ApproveError(wrote.message);
  return { target, issue, reason };
}

export interface WithdrawDeps {
  /** The directory loom runs in: where `--repo=NAME` resolves and the store lives. */
  cwd?: string;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/** One line for a thread `withdraw` parked: its target, issue, and state. */
export function withdrawLine(withdrawn: Withdrawn): string {
  return `withdraw ${withdrawn.target}: ${withdrawn.issue}, parked`;
}

/**
 * `loom withdraw --repo=NAME --issue=ID --reason=TEXT`: exit 0 with one line
 * for the thread it parked, 1 with the cause when it refuses, 2 on misuse.
 *
 * The thread record is loaded here, not at this file's top, as `approve` does:
 * `src/thread.ts` imports the weaver, and loading it with this module would
 * close the circle `tick` → `approve` → `thread` → `weaver`.
 */
export async function withdrawCommand(
  argv: readonly string[],
  deps: WithdrawDeps = {},
): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));

  const flags: Record<string, string> = {};
  for (const arg of argv) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match?.[1] === undefined || match[2] === undefined) {
      err(WITHDRAW_USAGE);
      return 2;
    }
    flags[match[1]] = match[2];
  }
  const repoFlag = flags.repo;
  const issue = flags.issue;
  const reason = flags.reason;
  if (
    repoFlag === undefined ||
    repoFlag === "" ||
    issue === undefined ||
    relative(issue) === "" ||
    reason === undefined ||
    reason.trim() === ""
  ) {
    err(WITHDRAW_USAGE);
    return 2;
  }

  let target: string;
  try {
    target = targetName(resolveRepo(repoFlag, cwd));
  } catch (error) {
    err(`loom withdraw: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const { ThreadDb: Open } = await import("./thread.ts");
  const threads = Open.open(resolve(cwd, DEFAULT_THREADS_DB));
  try {
    const withdrawn = withdraw({
      target,
      issue: relative(issue),
      reason,
      now: (deps.now ?? Date.now)(),
      threads,
    });
    out(withdrawLine(withdrawn));
    return 0;
  } catch (error) {
    if (error instanceof ApproveError) {
      err(`loom withdraw: ${error.message}`);
      return 1;
    }
    throw error;
  } finally {
    threads.close();
  }
}

/* ------------------------------------------------------------------ *
 * `loom resume`: start a stopped issue again (0100).
 * ------------------------------------------------------------------ */

export const RESUME_USAGE = "usage: loom resume --repo=NAME --issue=ID [--reason=TEXT]";

/** What `resume` started again. */
export interface Resumed {
  target: string;
  issue: string;
  /** The reason the release wrote on the thread, or null when it wrote none. */
  reason: string | null;
}

/** The transitions one resume reads, and the one it writes. */
export interface ResumeStore {
  get(target: string, issue: string): Thread | undefined;
  release(target: string, issue: string, now: number, reason?: string): ThreadWrite;
}

export interface ResumeInput {
  target: string;
  issue: string;
  reason?: string;
  now: number;
  threads: ResumeStore;
}

/**
 * Move a `parked` thread back to `ready`, or refuse and write nothing.
 *
 * A thread loom does not hold is refused, and so is one in any state other
 * than `parked`: `release` is the only way out of `parked`, and it is offered
 * to nothing else. A thread the owner withdrew carries `NO_LONGER_APPROVED` in
 * its reason, and starting it again would be an approval loom has not been
 * given, so it is refused: the issue is approved again by its own commit, not
 * by this command.
 *
 * The move itself is the store's own `release` transition, so the row and its
 * `thread_events` row commit together. A reason is written only when the owner
 * names one; a resume that names none leaves the thread with no reason, which
 * is what the release's own default is.
 */
export function resume(input: ResumeInput): Resumed {
  const { target, issue } = input;
  const thread = input.threads.get(target, issue);
  if (thread === undefined) {
    throw new ApproveError(`no thread for ${issue} on ${target}`);
  }
  if (thread.state !== "parked") {
    throw new ApproveError(
      `${issue} is ${thread.state} on ${target}; only a parked thread can be resumed`,
    );
  }
  if ((thread.reason ?? "").includes(NO_LONGER_APPROVED)) {
    throw new ApproveError(
      `${issue} is no longer approved on ${target}; approve it again before it can be resumed`,
    );
  }
  const reason = input.reason?.trim() ?? "";
  const wrote =
    reason === ""
      ? input.threads.release(target, issue, input.now)
      : input.threads.release(target, issue, input.now, reason);
  if (!wrote.ok) throw new ApproveError(wrote.message);
  return { target, issue, reason: wrote.thread.reason };
}

export interface ResumeDeps {
  /** The directory loom runs in: where `--repo=NAME` resolves and the store lives. */
  cwd?: string;
  now?: () => number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/** One line for a thread `resume` started again: its target, issue, and state. */
export function resumeLine(resumed: Resumed): string {
  return `resume ${resumed.target}: ${resumed.issue}, ready`;
}

/**
 * `loom resume --repo=NAME --issue=ID [--reason=TEXT]`: exit 0 with one line
 * for the thread it started again, 1 with the cause when it refuses, 2 on
 * misuse.
 *
 * The thread record is loaded here, not at this file's top, as `approve` does:
 * `src/thread.ts` imports the weaver, and loading it with this module would
 * close the circle `tick` → `approve` → `thread` → `weaver`.
 */
export async function resumeCommand(
  argv: readonly string[],
  deps: ResumeDeps = {},
): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));

  const flags: Record<string, string> = {};
  for (const arg of argv) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match?.[1] === undefined || match[2] === undefined) {
      err(RESUME_USAGE);
      return 2;
    }
    flags[match[1]] = match[2];
  }
  const repoFlag = flags.repo;
  const issue = flags.issue;
  if (repoFlag === undefined || repoFlag === "" || issue === undefined || relative(issue) === "") {
    err(RESUME_USAGE);
    return 2;
  }

  let target: string;
  try {
    target = targetName(resolveRepo(repoFlag, cwd));
  } catch (error) {
    err(`loom resume: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const { ThreadDb: Open } = await import("./thread.ts");
  const threads = Open.open(resolve(cwd, DEFAULT_THREADS_DB));
  try {
    const resumed = resume({
      target,
      issue: relative(issue),
      ...(flags.reason === undefined ? {} : { reason: flags.reason }),
      now: (deps.now ?? Date.now)(),
      threads,
    });
    out(resumeLine(resumed));
    return 0;
  } catch (error) {
    if (error instanceof ApproveError) {
      err(`loom resume: ${error.message}`);
      return 1;
    }
    throw error;
  } finally {
    threads.close();
  }
}
