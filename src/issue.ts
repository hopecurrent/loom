// SPDX-License-Identifier: Apache-2.0
/**
 * The issue gate: the five things a task file must state before a session may
 * start. A parser and one result type; the command line only prints it.
 *
 * Every task file states a Definition of done, a Verification, Non-goals and a
 * Surface delta, plus Size or Goal. A file that states one and not the rest is
 * refused, and every missing section is named.
 */

import { globSync, readFileSync } from "node:fs";

/** The sections every new task file must have. `Size` is checked with them. */
export const SECTIONS = [
  "Definition of done",
  "Verification",
  "Non-goals",
  "Surface delta",
  "Size",
] as const;

/** The four sections whose absence always refuses a task. */
export const REQUIRED_SECTIONS = [
  "Definition of done",
  "Verification",
  "Non-goals",
  "Surface delta",
] as const;

export type Section = (typeof SECTIONS)[number];

export interface IssueReport {
  /** True only when every required section is present and the verification is usable. */
  ok: boolean;
  valid: boolean;
  /** Every required section that is absent or empty, in canonical order. */
  missing: Section[];
  missingSections: Section[];
  /** Sections present but unusable. */
  invalid: Section[];
  /** One human-readable sentence per refusal. */
  problems: string[];
  /** The body of each recognised section, keyed by its canonical name. */
  sections: Partial<Record<Section | "Goal", string>>;
  /** The headings as they appeared in the file. */
  headings: string[];
}

/** A heading, its level, its canonical section when it names one, and the body under it. */
interface Heading {
  text: string;
  level: number;
  canonical: Section | "Goal" | null;
  body: string;
}

const ALIASES = new Map<string, Section | "Goal">([
  ["definition of done", "Definition of done"],
  ["verification", "Verification"],
  ["non-goals", "Non-goals"],
  ["non goals", "Non-goals"],
  ["surface delta", "Surface delta"],
  ["size", "Size"],
  ["goal", "Goal"],
]);

/** Lowercase, unquote and un-emphasise a heading before matching it. */
function key(text: string): string {
  return text
    .replace(/[`*_]/g, "")
    .replace(/^the\s+/i, "")
    .replace(/[.:;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** A fence opens with ``` or ~~~ and closes with the same character, at the same length or longer. */
function fenceAt(line: string): { char: string; length: number } | null {
  const match = /^\s*(`{3,}|~{3,})/.exec(line);
  return match === null ? null : { char: match[1][0], length: match[1].length };
}

/**
 * Split a markdown file into headings and the text under each.
 *
 * A heading in a fence or an HTML comment is not a heading. A body runs to the
 * next heading of the same level or higher, so a `###` sub-heading belongs to
 * the section that contains it.
 */
function readHeadings(markdown: string): Heading[] {
  const lines = markdown.split(/\r?\n/);
  const found: { line: number; level: number; text: string }[] = [];
  let fence: { char: string; length: number } | null = null;
  let comment = false;

  for (const [line, value] of lines.entries()) {
    const marker = fenceAt(value);
    if (fence !== null) {
      if (marker !== null && marker.char === fence.char && marker.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (marker !== null) {
      fence = marker;
      continue;
    }
    if (comment) {
      if (value.includes("-->")) comment = false;
      continue;
    }
    const opened = value.indexOf("<!--");
    if (opened !== -1) {
      if (value.indexOf("-->", opened + 4) === -1) comment = true;
      continue;
    }
    const match = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(value);
    if (match) found.push({ line, level: match[1].length, text: match[2].trim() });
  }

  return found.map((heading, index) => {
    let end = lines.length;
    for (let i = index + 1; i < found.length; i += 1) {
      if (found[i].level <= heading.level) {
        end = found[i].line;
        break;
      }
    }
    return {
      text: heading.text,
      level: heading.level,
      canonical: ALIASES.get(key(heading.text)) ?? null,
      body: lines.slice(heading.line + 1, end).join("\n").trim(),
    };
  });
}

/** A size is a `## Size` heading or a `size:` line in the front matter, nowhere else. */
function declaresSize(markdown: string): boolean {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  return front !== null && /^\s*size\s*:\s*\S+\s*$/im.test(front[1] ?? "");
}

/** Normalise a verification body so `tests pass`, `The tests pass.` match. */
function verificationWords(body: string): string {
  return body
    .replace(/```[a-zA-Z0-9]*\n?/g, " ")
    .replace(/~~~/g, " ")
    .replace(/`/g, "")
    .replace(/^\s*[-*+]\s*(?:\[[ xX]\]\s*)?/, "")
    .replace(/[.,;:!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:the|all|our|these|those)\s+)+/, "");
}

const TEST_WORDS = new Set(["test", "tests", "suite", "run"]);
const PASS_WORDS = new Set(["pass", "passes", "green", "succeed", "succeeds"]);
const FILLER_WORDS = new Set([
  "the",
  "all",
  "our",
  "these",
  "those",
  "are",
  "is",
  "still",
  "now",
  "locally",
  "here",
  "and",
  "they",
  "it",
  "works",
]);

/** What is wrong with a verification body, or null when it says what runs. */
function verificationProblem(body: string): string | null {
  const words = verificationWords(body);
  if (words === "") return "Verification is empty; say what runs";
  const tokens = words.split(" ").filter((token) => token !== "");
  const bare =
    tokens.length > 0 &&
    tokens.length <= 8 &&
    tokens.every((token) => TEST_WORDS.has(token) || PASS_WORDS.has(token) || FILLER_WORDS.has(token)) &&
    tokens.some((token) => TEST_WORDS.has(token)) &&
    tokens.some((token) => PASS_WORDS.has(token));
  if (bare) {
    return 'Verification says only "tests pass"; say what runs and what it proves';
  }
  return null;
}

/**
 * Parse a task file and report whether a session may start from it. Every
 * missing section is named, not just the first.
 */
export function parseIssue(markdown: string): IssueReport {
  const headings = readHeadings(markdown);
  const sections: Partial<Record<Section | "Goal", string>> = {};
  const seen = new Map<Section | "Goal", number>();

  for (const heading of headings) {
    if (heading.canonical !== null) {
      const count = (seen.get(heading.canonical) ?? 0) + 1;
      seen.set(heading.canonical, count);
      if (count === 1) sections[heading.canonical] = heading.body;
    }
  }

  const missing: Section[] = [];
  const invalid: Section[] = [];
  const problems: string[] = [];

  for (const section of REQUIRED_SECTIONS) {
    if ((seen.get(section) ?? 0) > 1) {
      invalid.push(section);
      problems.push(`duplicate ${section}`);
      continue;
    }
    const body = sections[section];
    if (body === undefined || body.trim() === "") {
      missing.push(section);
      problems.push(`missing ${section}`);
      continue;
    }
    if (section === "Verification") {
      const problem = verificationProblem(body);
      if (problem !== null) {
        invalid.push(section);
        problems.push(problem);
      }
    }
  }

  // `PROTOCOL.md` names Goal instead of Size as the fifth heading. A file that
  // states Goal is complete in that shape; a file that does not must state a
  // size, either as a heading or in its metadata.
  const hasGoal = (sections.Goal ?? "").trim() !== "";
  const hasSize = (sections.Size ?? "").trim() !== "" || declaresSize(markdown);
  if (!hasGoal && !hasSize) {
    missing.push("Size");
    problems.push("missing Size");
  }

  const ok = missing.length === 0 && invalid.length === 0;
  return {
    ok,
    valid: ok,
    missing,
    missingSections: [...missing],
    invalid,
    problems,
    sections,
    headings: headings.map((heading) => heading.text),
  };
}

/** The parser's result, under the name a caller reads more naturally. */
export function checkIssue(markdown: string): IssueReport {
  return parseIssue(markdown);
}

export interface FileReport extends IssueReport {
  path: string;
  file: string;
}

/** Check one file. An unreadable file is a refusal, never a silent skip. */
export function checkIssueFile(path: string): FileReport {
  let markdown: string;
  try {
    markdown = readFileSync(path, "utf8");
  } catch (error) {
    const reason = (error as Error).message;
    return {
      ...parseIssue(""),
      ok: false,
      valid: false,
      missing: [],
      missingSections: [],
      problems: [`cannot read ${path}: ${reason}`],
      path,
      file: path,
    };
  }
  return { ...parseIssue(markdown), path, file: path };
}

export interface IssueDeps {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Expand the shell's `plan/issues/*.md` where a caller passed it unexpanded. */
function files(patterns: readonly string[]): string[] {
  const found: string[] = [];
  for (const pattern of patterns) {
    if (/[*?[\]]/.test(pattern)) {
      const matches = globSync(pattern).sort();
      if (matches.length > 0) found.push(...matches);
      else found.push(pattern);
    } else {
      found.push(pattern);
    }
  }
  return found;
}

/** `loom issue check FILE...`: exit 1 when any file cannot start a session. */
export function issueCommand(argv: readonly string[], deps: IssueDeps): number {
  const [command, ...patterns] = argv;
  if (command !== "check") {
    deps.err(`loom: unknown issue command "${command ?? ""}"`);
    return 2;
  }
  const paths = files(patterns);
  if (paths.length === 0) {
    deps.err("loom: issue check needs at least one file");
    return 2;
  }

  let refused = false;
  for (const path of paths) {
    const report = checkIssueFile(path);
    if (!report.ok) {
      refused = true;
      deps.err(`${path}: ${report.problems.join("; ")}`);
    } else {
      deps.out(`ok ${path}`);
    }
  }
  return refused ? 1 : 0;
}

/** Names a caller may use; the parser is the same one. */
export const validateIssue = checkIssue;
export const issueCheck = checkIssue;
