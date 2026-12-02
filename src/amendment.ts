// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The amendment record: a later file that changes what an accepted issue says,
 * without editing the issue.
 *
 * Two rules from the org make this the cheap move. A newer doc says what it
 * supersedes at its top (`doc-newer-supersedes-and-says-so`, `spec/WORKING.md`),
 * and a deferral is a waiver with an owner and an expiry. An accepted issue is
 * consent, so the issue keeps its text and a dated amendment carries the change;
 * each affected issue names the amendment in its first lines, where a reader
 * already stands.
 *
 * This file holds the parser and the check. Nothing here edits an issue.
 */

import { existsSync, globSync, readFileSync } from "node:fs";
import { basename } from "node:path";

/** The three parts every amendment states, in this order. */
export const AMENDMENT_SECTIONS = [
  "What the tree said",
  "What it says now",
  "What each issue does",
] as const;

export const STATUSES = ["applied", "closed"] as const;
export type AmendmentStatus = (typeof STATUSES)[number];

export interface Amendment {
  path: string;
  affects: string[];
  owner: string;
  /** A lane id this deferral waits on, or a date, `YYYY-MM-DD`. */
  expires: string;
  status: AmendmentStatus;
  sections: Partial<Record<(typeof AMENDMENT_SECTIONS)[number], string>>;
}

export interface AmendmentProblem {
  file: string;
  problem: string;
}

/** The lines between the first `---` and the next, or undefined. */
function frontMatter(markdown: string): string[] | undefined {
  const lines = markdown.split(/\r?\n/);
  if ((lines[0] ?? "").trim() !== "---") return undefined;
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return close === -1 ? undefined : lines.slice(1, close);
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

/** The body under each level-two heading, keyed by its canonical name. */
function sections(markdown: string): Amendment["sections"] {
  const found: Amendment["sections"] = {};
  const lines = markdown.split(/\r?\n/);
  const front = frontMatter(markdown);
  const first = front === undefined ? 0 : front.length + 2;
  let current: (typeof AMENDMENT_SECTIONS)[number] | null = null;
  let body: string[] = [];
  const keep = (): void => {
    if (current !== null && found[current] === undefined) found[current] = body.join("\n").trim();
  };
  for (let index = first; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading !== null) {
      keep();
      const text = heading[1] ?? "";
      current = AMENDMENT_SECTIONS.find((name) => name === text) ?? null;
      body = [];
      continue;
    }
    if (current !== null) body.push(line);
  }
  keep();
  return found;
}

/** Read one amendment, or say why it cannot be read. */
export function readAmendment(path: string): Amendment | AmendmentProblem {
  const text = readFileSync(path, "utf8");
  const front = frontMatter(text);
  if (front === undefined) {
    return { file: path, problem: "no front matter; an amendment states its terms" };
  }
  const keys = new Map<string, string>();
  for (const line of front) {
    const match = /^([A-Za-z-]+):[ \t]*(.*)$/.exec(line);
    if (match === null) continue;
    keys.set((match[1] ?? "").toLowerCase(), (match[2] ?? "").trim());
  }
  const status = keys.get("status") ?? "applied";
  if (!(STATUSES as readonly string[]).includes(status)) {
    return { file: path, problem: `status ${status} is not one of ${STATUSES.join(", ")}` };
  }
  return {
    path,
    affects: ids(keys.get("affects") ?? ""),
    owner: keys.get("owner") ?? "",
    expires: keys.get("expires") ?? "",
    status: status as AmendmentStatus,
    sections: sections(text),
  };
}

/** The lanes file's row for one id: its state, or undefined. */
export function laneState(lanes: string, id: string): string | undefined {
  if (!existsSync(lanes)) return undefined;
  for (const line of readFileSync(lanes, "utf8").split(/\r?\n/)) {
    if (!line.trimStart().startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells[1] !== id) continue;
    return cells[4] ?? undefined;
  }
  return undefined;
}

/** The first `count` lines, for the header an issue must carry. */
function head(path: string, count: number): string {
  return readFileSync(path, "utf8").split(/\r?\n/).slice(0, count).join("\n");
}

export interface CheckOptions {
  amendments: string[];
  /** Where the issues live. Defaults to `plan/issues`. */
  issuesDir?: string;
  /** The lanes file, for an expiry that names a lane. Defaults to `LANES.md`. */
  lanes?: string;
  now: Date;
}

/**
 * Every amendment against every issue it names. Problems, in the order found:
 * a term missing, a part missing, an issue that does not exist, an issue that
 * does not name the amendment, an expiry that has arrived.
 */
export function checkAmendments(options: CheckOptions): AmendmentProblem[] {
  const problems: AmendmentProblem[] = [];
  const issuesDir = options.issuesDir ?? "plan/issues";
  const lanes = options.lanes ?? "LANES.md";
  const today = options.now.toISOString().slice(0, 10);

  for (const path of options.amendments) {
    const parsed = readAmendment(path);
    if ("problem" in parsed) {
      problems.push(parsed);
      continue;
    }
    const name = basename(path);
    const fail = (problem: string): void => {
      problems.push({ file: path, problem });
    };

    if (parsed.affects.length === 0) fail("affects names no issue");
    if (parsed.owner === "") fail("no owner; a deferral belongs to someone");
    if (parsed.expires === "") fail("no expiry; a deferral that never ends is the bar");
    for (const section of AMENDMENT_SECTIONS) {
      if ((parsed.sections[section] ?? "") === "") fail(`missing "${section}"`);
    }

    // A closed amendment has done its work: the issue's text has caught up, and
    // the pointer may go. An applied one still governs, so the issue names it.
    for (const id of parsed.status === "applied" ? parsed.affects : []) {
      const matches = globSync(`${issuesDir}/${id}*.md`);
      if (matches.length === 0) {
        fail(`affects ${id}, and ${issuesDir}/${id}*.md does not exist`);
        continue;
      }
      for (const issue of matches) {
        if (!head(issue, 12).includes(name)) {
          fail(`${issue} does not name ${name} in its first twelve lines`);
        }
      }
    }

    if (parsed.status !== "applied") continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(parsed.expires)) {
      if (parsed.expires < today) fail(`the deferral expired on ${parsed.expires}`);
      continue;
    }
    const state = laneState(lanes, parsed.expires);
    if (state === "done") fail(`the deferral outlived ${parsed.expires}, which is done`);
  }
  return problems;
}

export interface AmendmentIO {
  out: (line: string) => void;
  err: (line: string) => void;
}

/**
 * `loom amendment check FILE...`: read each amendment and the issues it names.
 * Exit 1 with one line per problem, 0 when every amendment holds together.
 */
export function amendmentCommand(argv: readonly string[], io: AmendmentIO, now: () => Date): number {
  const args = argv[0] === "check" ? argv.slice(1) : argv;
  const value = (name: string): string | undefined => {
    const found = args.find((arg) => arg.startsWith(`--${name}=`));
    return found?.slice(name.length + 3);
  };
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (files.length === 0) {
    io.err("usage: loom amendment check FILE... [--issues=DIR] [--lanes=FILE]");
    return 2;
  }
  const problems = checkAmendments({
    amendments: files,
    issuesDir: value("issues"),
    lanes: value("lanes"),
    now: now(),
  });
  if (problems.length === 0) {
    for (const file of files) io.out(`ok ${file}`);
    return 0;
  }
  for (const problem of problems) io.err(`${problem.file}: ${problem.problem}`);
  return 1;
}
