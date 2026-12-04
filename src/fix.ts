// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The fix task's text: a failure in, one task out.
 *
 * The tick holds the attempt count and the queue (`src/tick.ts`), so this file
 * keeps no record of its own. What it holds is the task's text, `fixTaskText`,
 * and the pieces that text is made of: the failing command, the last 200 lines
 * of its output, the issue's definition of done, and the rule that the checks
 * belong to the repository.
 *
 * A fix run may not change the checks or the test setup. The land enforces it:
 * `fixGuard` is handed to `land` and refuses a diff, since the fix began, that
 * touches `FIX_PROTECTED`.
 *
 * Loom records; it does not judge. This file decides nothing about whether a
 * fix is good.
 */

import { spawnSync } from "node:child_process";
import { basename, join, resolve } from "node:path";
import { parseIssue } from "./issue.ts";
import { CHECKS_PATH, land, POLICY_PATHS } from "./land.ts";
import type { LandOptions, LandResult } from "./land.ts";

/** Where a fix task's text is written, one file per task. */
export const FIX_TASKS_DIR = "var/fix";

/** How many fix tasks one issue may have. The next failure is `needs:human`. */
export const MAX_FIX_ATTEMPTS = 2;

/** How many lines of the failing output a fix task carries. */
export const OUTPUT_LINES = 200;

/** The label a person looks for, and the tick writes. */
export const NEEDS_HUMAN = "needs:human";

/** A fix task runs ahead of ordinary work: a red branch is the oldest debt. */
export const FIX_PRIORITY = 100;

/* ------------------------------------------------------------------ *
 * the failure
 * ------------------------------------------------------------------ */

/** What failed, in the terms a fix task needs. */
export interface Failure {
  /** The issue whose work failed, as `plan/issues` names it. */
  issue: string;
  /** The branch the fix continues on. */
  branch: string;
  /** The commit that failed. The task names it. */
  head: string;
  /** The command that failed. */
  command: string;
  /** Everything it printed; the task keeps the last `OUTPUT_LINES` lines. */
  output: string;
}

/**
 * Files and directories a fix may not touch: what the land already protects,
 * plus the test setup. A path ending in `/` is a directory prefix; any other
 * entry matches the path itself at the root.
 */
export const FIX_PROTECTED_PATHS: readonly string[] = [...POLICY_PATHS];

/** Test configuration, matched by file name at any depth. */
export const FIX_PROTECTED_NAMES: readonly string[] = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  ".eslintrc",
  ".eslintrc.json",
  ".eslintrc.js",
  "tsconfig.json",
  "jest.config.js",
  "jest.config.ts",
  "jest.config.mjs",
  "jest.config.cjs",
  "vitest.config.js",
  "vitest.config.ts",
  "vitest.config.mjs",
  "pytest.ini",
  "tox.ini",
  "conftest.py",
  ".rspec",
  "phpunit.xml",
  "phpunit.xml.dist",
  ".mocharc.json",
  ".mocharc.js",
  ".mocharc.yml",
  ".mocharc.yaml",
];

/** The last `max` lines of `text`, without the trailing newline. */
export function tailLines(text: string, max: number = OUTPUT_LINES): string {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  return lines.slice(Math.max(0, lines.length - max)).join("\n");
}

/** Land refusals that are the candidate's fault. The others (a lock, a moved base) are not. */
const FIXABLE: ReadonlySet<string> = new Set(["checks-failed", "policy"]);

/**
 * A failed land as a `Failure`, or `undefined` when the land did not fail on
 * the candidate's account (it landed, or was locked, or `main` moved).
 */
export function failureFromLand(
  result: LandResult,
  context: { issue: string; head: string },
): Failure | undefined {
  if (result.landed || !FIXABLE.has(result.reason)) return undefined;
  return {
    issue: context.issue,
    head: context.head,
    branch: result.branch,
    command:
      result.failedCheck ?? `loom land ${result.branch} (refused: ${result.reason})`,
    output: result.output ?? result.detail,
  };
}

/* ------------------------------------------------------------------ *
 * the task
 * ------------------------------------------------------------------ */

/** The issue's definition of done, or the whole brief when it states none. */
export function definitionOfDone(issueText: string): string {
  const done = parseIssue(issueText).sections["Definition of done"];
  if (done !== undefined && done.trim() !== "") return done.trim();
  return issueText.trim();
}

/**
 * The text of a fix task. Pure: the same failure and the same issue give the
 * same text.
 */
export function fixTaskText(failure: Failure, issueText: string, attempt: number): string {
  const protectedList = [
    ...FIX_PROTECTED_PATHS.map((p) => `\`${p}\``),
    ...FIX_PROTECTED_NAMES.map((n) => `\`${n}\``),
  ].join(", ");
  return [
    `# Fix ${failure.issue}: attempt ${attempt} of ${MAX_FIX_ATTEMPTS}`,
    "",
    `The branch \`${failure.branch}\` at \`${failure.head}\` failed. Continue on that branch ` +
      "and make the failing command pass.",
    "",
    "## The rule",
    "",
    "The checks belong to the repository, not to this fix. Do not edit " +
      `\`${CHECKS_PATH}\`, the checks script, the workflows or the test configuration, ` +
      "and do not delete, skip or loosen a test to get green. The land refuses a diff " +
      `that touches them (${protectedList}).`,
    "",
    "## The failing command",
    "",
    "```sh",
    failure.command,
    "```",
    "",
    `## The last ${OUTPUT_LINES} lines of its output`,
    "",
    "```",
    tailLines(failure.output),
    "```",
    "",
    "## Definition of done",
    "",
    definitionOfDone(issueText),
    "",
  ].join("\n");
}

/* ------------------------------------------------------------------ *
 * the land refuses a fix that touches the checks
 * ------------------------------------------------------------------ */

/** Is `file` one a fix may not change? */
export function isProtected(file: string): boolean {
  if (FIX_PROTECTED_PATHS.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p))) {
    return true;
  }
  return FIX_PROTECTED_NAMES.includes(basename(file));
}

function git(cwd: string, args: readonly string[]): string | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"]) {
    delete env[name];
  }
  const ran = spawnSync("git", [...args], { cwd, encoding: "utf8", env });
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/**
 * The guard `land` runs for a fix. It looks at what the fix changed since the
 * head that failed, so the original work's own test files are not held against
 * it. If the failed head is no longer an ancestor (history was rewritten), it
 * looks at everything since `main` rather than trust a base it cannot see.
 */
export function fixGuard(failedHead: string): NonNullable<LandOptions["guard"]> {
  return ({ repo, base, head }) => {
    const ancestor =
      git(repo, ["merge-base", "--is-ancestor", failedHead, head]) !== undefined;
    const range = ancestor ? `${failedHead}..${head}` : `${base}...${head}`;
    const files = git(repo, ["diff", "--name-only", range]);
    if (files === undefined) return [`(cannot read the diff ${range})`];
    return files.split("\n").filter((f) => f !== "" && isProtected(f));
  };
}

/** `land` for a branch a fix task produced: the same land, with the fix's guard on. */
export function landFix(options: LandOptions, failedHead: string): LandResult {
  const own = options.guard;
  const fix = fixGuard(failedHead);
  return land({
    ...options,
    guard: (diff) => [...fix(diff), ...(own?.(diff) ?? [])],
  });
}

/** The path a fix task's text is written to, for a caller that has only the id. */
export function taskPathFor(cwd: string, jobId: string): string {
  return join(resolve(cwd), FIX_TASKS_DIR, `${jobId}.md`);
}
