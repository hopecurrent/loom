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
 */

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { FrontMatterApproved } from "./approved.ts";
import type { ApprovedIssue } from "./approved.ts";
import { resolveRepo } from "./runner.ts";
import {
  DEFAULT_THREAD_BUDGET_ATTEMPTS,
  DEFAULT_THREAD_BUDGET_MICRO_USD,
  DEFAULT_THREADS_DB,
  issueModel,
  targetName,
} from "./tick.ts";
import type { ThreadDb } from "./thread.ts";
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
