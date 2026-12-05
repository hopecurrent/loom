// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The approved port: which issues the owner approved, and the first adapter.
 *
 * The core asks `Approved` for the issues the owner approved; an adapter
 * answers. The owner's approval is the only approval a run needs
 * (`runtime-unattended-run-conditions`), so a run never approves its own work:
 * the adapter below reads `main`'s commit and nothing else, and the lander
 * refuses a diff that changes an `approved:` line.
 *
 * The adapter reads the front matter of `plan/issues/*.md` at `main`, with
 * `git show`. It never reads the working tree, so an uncommitted edit approves
 * nothing.
 *
 * The second adapter reads the thread store instead: an issue is in the view
 * when it has a thread that is neither `landed` nor `parked`, which is what
 * `loom approve` writes (`JOB-approved-from-store`). The tick uses that one, so
 * a file on `main` with an `approved:` line and no thread is not worked a
 * second time.
 */

import { spawnSync } from "node:child_process";
import type { Thread } from "./core/index.ts";

/** The directory the adapter reads, relative to the repository's root. */
export const ISSUES_DIR = "plan/issues";

/** A date, and nothing else, approves an issue. */
const APPROVED = /^\d{4}-\d{2}-\d{2}$/;

/** One issue the owner approved. */
export interface ApprovedIssue {
  /** The issue's id, from its front matter or its file name. */
  id: string;
  /** The task file's path, relative to the repository. */
  task: string;
  /** The ids this issue waits on. */
  blockedBy: string[];
  /** The issue's priority; 0 when it states none. */
  priority: number;
  /** The issue's budget in units, absent when it states none. */
  budget?: number;
}

/** One issue that has a thread: what the thread is, and what the issue says. */
export interface ThreadApprovedIssue extends ApprovedIssue {
  /** The commit the thread runs from: its input commit. */
  commit: string;
  /** The model the thread runs. */
  model: string;
}

/** Why the adapter could not read an issue's approval, and which file. */
export interface ApprovedProblem {
  file: string;
  problem: string;
}

/** What the adapter read from `main`. */
export interface ApprovedAnswer {
  issues: ApprovedIssue[];
  /** A file the adapter read and could not use, or empty when all was well. */
  problems: ApprovedProblem[];
}

/** The port: the core asks, an adapter answers. */
export interface Approved {
  /** Every issue the owner approved, in id order, with what it says about itself. */
  approved(repo: string): ApprovedIssue[];
  /** The same answer, with the files that were refused and why. */
  read(repo: string): ApprovedAnswer;
}

/* ------------------------------------------------------------------ *
 * git
 * ------------------------------------------------------------------ */

/**
 * Variables that point git at a repository. An adapter run from inside a hook
 * inherits them, and they would send `git show` to the wrong tree.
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

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of REPO_ENV) delete env[name];
  return env;
}

function git(cwd: string, args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const ran = spawnSync("git", args, { cwd, encoding: "utf8", env: cleanEnv() });
  return { status: ran.status ?? -1, stdout: ran.stdout, stderr: ran.stderr };
}

/** The commit `ref` names, or undefined. */
function commitOf(repo: string, ref: string): string | undefined {
  const ran = git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/** The issue files under `dir` at `commit`, in name order. */
function issueFiles(repo: string, commit: string, dir: string): string[] {
  const ran = git(repo, ["ls-tree", "--name-only", commit, `${dir}/`]);
  if (ran.status !== 0) return [];
  return ran.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.endsWith(".md"))
    .sort();
}

/** The file's text at `commit`, or undefined when it is not there. */
function fileAt(repo: string, commit: string, path: string): string | undefined {
  const ran = git(repo, ["show", `${commit}:${path}`]);
  return ran.status === 0 ? ran.stdout : undefined;
}

/* ------------------------------------------------------------------ *
 * front matter
 * ------------------------------------------------------------------ */

/** The lines between the first `---` and the next, or undefined. */
function frontMatter(markdown: string): string[] | undefined {
  const lines = markdown.split(/\r?\n/);
  if ((lines[0] ?? "").trim() !== "---") return undefined;
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return close === -1 ? undefined : lines.slice(1, close);
}

/** The front matter's keys, lowercased, last one wins. */
function keys(front: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of front) {
    const match = /^([A-Za-z-]+):[ \t]*(.*)$/.exec(line);
    if (match === null) continue;
    found.set((match[1] ?? "").toLowerCase(), (match[2] ?? "").trim());
  }
  return found;
}

/** `0011`, or `[0011, 0012]`; trimmed, in order, without duplicates. */
function ids(value: string): string[] {
  const inner = value.trim().replace(/^\[|\]$/g, "");
  const seen: string[] = [];
  for (const part of inner.split(",")) {
    const id = part.trim().replace(/^["']|["']$/g, "");
    if (id !== "" && !seen.includes(id)) seen.push(id);
  }
  return seen;
}

/** The issue's id: its front matter's, or its file name's `0039` from `0039-the-brief`. */
function idOf(found: Map<string, string>, path: string): string {
  const stated = ids(found.get("id") ?? "")[0];
  if (stated !== undefined) return stated;
  const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  return /^\d+/.exec(name)?.[0] ?? name;
}

/** Just the id, for ordering: `0039`, or the whole name when it has no number. */
function sortKey(id: string): [number, string] {
  const match = /^(\d+)/.exec(id);
  return match === null ? [Number.POSITIVE_INFINITY, id] : [Number(match[1]), id];
}

/** A positive whole number from the front matter, or undefined. */
function number(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

/* ------------------------------------------------------------------ *
 * the adapter
 * ------------------------------------------------------------------ */

export interface FrontMatterApprovedOptions {
  /** The branch the approval is read from. Defaults to `main`. */
  base?: string;
  /** Where the issues live, relative to the repository root. Defaults to `plan/issues`. */
  dir?: string;
}

/**
 * The first adapter: the front matter of the issues at `main`.
 *
 * An issue counts as approved when its front matter holds `approved:` and a
 * date. A missing key is not approved; a key without a `YYYY-MM-DD` date is
 * refused, and the file is named in `read().problems`.
 */
export class FrontMatterApproved implements Approved {
  private readonly base: string;
  private readonly dir: string;

  constructor(options: FrontMatterApprovedOptions = {}) {
    this.base = options.base ?? "main";
    this.dir = (options.dir ?? ISSUES_DIR).replace(/\/+$/, "");
  }

  read(repo: string): ApprovedAnswer {
    const commit = commitOf(repo, this.base);
    // No `main`: nothing is approved. An adapter that guessed would approve
    // against the owner's word, so it answers nothing.
    if (commit === undefined) return { issues: [], problems: [] };

    const issues: ApprovedIssue[] = [];
    const problems: ApprovedProblem[] = [];
    for (const path of issueFiles(repo, commit, this.dir)) {
      const text = fileAt(repo, commit, path);
      if (text === undefined) continue;
      const front = frontMatter(text);
      if (front === undefined) continue;
      const found = keys(front);
      if (!found.has("approved")) continue;

      const date = found.get("approved") ?? "";
      if (!APPROVED.test(date)) {
        problems.push({ file: path, problem: `approved is "${date}", not a YYYY-MM-DD date` });
        continue;
      }

      const priority = number(found.get("priority"));
      const budget = number(found.get("budget"));
      issues.push({
        id: idOf(found, path),
        task: path,
        blockedBy: ids(found.get("blocked-by") ?? ""),
        priority: priority ?? 0,
        ...(budget === undefined ? {} : { budget }),
      });
    }

    issues.sort((a, b) => {
      const [na, sa] = sortKey(a.id);
      const [nb, sb] = sortKey(b.id);
      return na - nb || sa.localeCompare(sb);
    });
    return { issues, problems };
  }

  approved(repo: string): ApprovedIssue[] {
    return this.read(repo).issues;
  }
}

/* ------------------------------------------------------------------ *
 * the second adapter
 * ------------------------------------------------------------------ */

/** The threads one target has, the commit they are worked from, and `main`. */
export interface ThreadApprovedOptions {
  /** The target whose threads are read. */
  target: string;
  /** The threads themselves. */
  threads: readonly Thread[];
  /**
   * The branch the owner's word is read from when a thread's own record cannot
   * say it. Defaults to `main`.
   */
  base?: string;
}

/**
 * An issue's own front matter at `commit`: the ids it waits on, and its
 * priority. A file that is not there, or has no front matter, says nothing, so
 * the issue waits on nothing and holds priority 0.
 */
function statedAt(
  repo: string,
  commit: string,
  issue: string,
): { blockedBy: string[]; priority: number } | undefined {
  const text = fileAt(repo, commit, `${ISSUES_DIR}/${issue}.md`);
  if (text === undefined) return undefined;
  const front = frontMatter(text);
  if (front === undefined) return undefined;
  const found = keys(front);
  return { blockedBy: ids(found.get("blocked-by") ?? ""), priority: number(found.get("priority")) ?? 0 };
}

/**
 * The second adapter: the issues that have a thread on this target, other than
 * a `landed` one, which is done, and a `parked` one, which waits on a person's
 * word.
 *
 * It lists no directory: each entry's `blocked-by` and priority are read from
 * the issue's file at the thread's own input commit, with `git show`, so an
 * issue approved before the thread was opened carries what it said then. An
 * entry's commit is the thread's input commit; the thread is what says which
 * model the issue runs. A thread whose issue has no `approved:` line at that
 * commit is refused, and the file is named in `read().problems`.
 *
 * The port's `approved(repo)` answers without that check, as the first adapter
 * does; the tick reads `approvedFor` and hears the refusal.
 *
 * A thread whose issue has no `approved:` date at `main` any more is left out
 * too, which is how a withdrawal made by removing the line reaches the tick.
 * A withdrawn thread that `loom withdraw` parked is out of the list by its
 * state; `decide` reads the park's reason for it.
 */
export class ThreadApproved implements Approved {
  private readonly target: string;
  private readonly threads: readonly Thread[];
  private readonly base: string;

  constructor(options: ThreadApprovedOptions) {
    this.target = options.target;
    this.threads = options.threads;
    this.base = options.base ?? "main";
  }

  /** The port's read, with nothing to list: this adapter reads `readFor`. */
  read(): ApprovedAnswer {
    return { issues: [], problems: [] };
  }

  /** The port's answer, without the threads whose issue is not approved. */
  approved(repo: string): ThreadApprovedIssue[] {
    return this.approvedFor(repo);
  }

  /** The issues whose threads are still in the loop, in id order. */
  approvedFor(repo: string): ThreadApprovedIssue[] {
    return this.readFor(repo).issues;
  }

  /**
   * The same answer, for a caller that has already read the target's `main`.
   * The tick fetches and reads `main` before it builds the view, and an issue
   * handed in at that commit has no `rev-parse <base>` until the clone's own
   * `main` moves; so the commit the word lives at is the caller's.
   */
  approvedAt(repo: string, head: string | undefined): ThreadApprovedIssue[] {
    return this.readFrom(repo, head).issues;
  }

  /** The same answer, with the threads whose issue is not approved at its commit. */
  readFor(repo: string): { issues: ThreadApprovedIssue[]; problems: ApprovedProblem[] } {
    return this.readFrom(repo, commitOf(repo, this.base));
  }

  /** `readFor`, with the commit the owner's word lives at named by the caller. */
  private readFrom(
    repo: string,
    head: string | undefined,
  ): { issues: ThreadApprovedIssue[]; problems: ApprovedProblem[] } {
    const issues: ThreadApprovedIssue[] = [];
    const problems: ApprovedProblem[] = [];
    for (const thread of this.threads) {
      if (thread.target !== this.target) continue;
      if (thread.state === "landed" || thread.state === "parked") continue;
      const path = `${ISSUES_DIR}/${thread.issue}.md`;
      const text = fileAt(repo, thread.inputCommit, path);
      const front = text === undefined ? undefined : frontMatter(text);
      if (front === undefined) {
        problems.push({
          file: path,
          problem: `the thread's commit ${thread.inputCommit} does not hold the issue's front matter`,
        });
        continue;
      }
      const found = keys(front);
      const date = found.get("approved") ?? "";
      if (!APPROVED.test(date)) {
        problems.push({
          file: path,
          problem:
            date === ""
              ? `the issue has no approved date at the thread's commit ${thread.inputCommit}`
              : `approved is "${date}", not a YYYY-MM-DD date`,
        });
        continue;
      }
      // The owner may have taken the line away since: the thread is read from
      // the commit it was opened at, and `main` is where the word lives now.
      if (head !== undefined && head !== thread.inputCommit) {
        const now = fileAt(repo, head, path);
        const today = now === undefined ? undefined : frontMatter(now);
        const still = today === undefined ? "" : (keys(today).get("approved") ?? "");
        if (!APPROVED.test(still)) continue;
      }
      const stated = statedAt(repo, thread.inputCommit, thread.issue);
      issues.push({
        id: thread.issue,
        task: path,
        blockedBy: stated?.blockedBy ?? [],
        priority: stated?.priority ?? 0,
        commit: thread.inputCommit,
        model: thread.model,
      });
    }

    issues.sort((a, b) => {
      const [na, sa] = sortKey(a.id);
      const [nb, sb] = sortKey(b.id);
      return na - nb || sa.localeCompare(sb);
    });
    return { issues, problems };
  }
}

/* ------------------------------------------------------------------ *
 * the command line
 * ------------------------------------------------------------------ */

export const APPROVED_USAGE = "usage: loom approved --repo=PATH [--base=main] [--issues=DIR]";

export interface ApprovedDeps {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** One line per approved issue: its id, priority, budget, blocked-by, and file. */
export function approvedLine(issue: ApprovedIssue): string {
  const budget = issue.budget === undefined ? "-" : String(issue.budget);
  const blocked = issue.blockedBy.length === 0 ? "-" : issue.blockedBy.join(",");
  return `${issue.id}\tpriority=${issue.priority}\tbudget=${budget}\tblocked-by=${blocked}\t${issue.task}`;
}

/**
 * `loom approved --repo=PATH`: exit 0 with one line per approved issue, 1 when
 * a file carries an approval the adapter cannot read, and 2 on misuse.
 */
export function approvedCommand(argv: readonly string[], deps: ApprovedDeps): number {
  const flags: Record<string, string> = {};
  for (const arg of argv) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match?.[1] !== undefined && match[2] !== undefined) flags[match[1]] = match[2];
    else {
      deps.err(APPROVED_USAGE);
      return 2;
    }
  }
  if (flags.repo === undefined) {
    deps.err(APPROVED_USAGE);
    return 2;
  }

  const adapter = new FrontMatterApproved({
    ...(flags.base === undefined ? {} : { base: flags.base }),
    ...(flags.issues === undefined ? {} : { dir: flags.issues }),
  });
  const answer = adapter.read(flags.repo);
  for (const issue of answer.issues) deps.out(approvedLine(issue));
  for (const problem of answer.problems) deps.err(`${problem.file}: ${problem.problem}`);
  return answer.problems.length === 0 ? 0 : 1;
}
