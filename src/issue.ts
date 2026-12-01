// SPDX-License-Identifier: Apache-2.0
/**
 * The issue gate: the five things a task file must state before a session may
 * start. A parser and one result type; the command line only prints it.
 *
 * The plan is mid-migration. Files written to `plan/PROTOCOL.md` carry Goal,
 * Definition of done, Verification, Non-goals and Surface delta; older files
 * carry Seam, What to build, Invariants, Mechanism and Steps. Both are a brief
 * a session can start from, so both pass. A file that claims neither shape is
 * checked against the protocol's sections and every missing one is named.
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
  /** True when the file has the older brief shape and no protocol heading. */
  legacy: boolean;
}

/** A heading, its canonical section when it names one, and the body under it. */
interface Heading {
  text: string;
  key: string;
  canonical: Section | "Goal" | null;
  body: string;
}

const ALIASES = new Map<string, Section | "Goal">([
  ["definition of done", "Definition of done"],
  ["done", "Definition of done"],
  ["done when", "Definition of done"],
  ["acceptance criteria", "Definition of done"],
  ["verification", "Verification"],
  ["verification plan", "Verification"],
  ["verify", "Verification"],
  ["how to verify", "Verification"],
  ["non-goals", "Non-goals"],
  ["non goals", "Non-goals"],
  ["non-goal", "Non-goals"],
  ["non goal", "Non-goals"],
  ["out of scope", "Non-goals"],
  ["surface delta", "Surface delta"],
  ["surface change", "Surface delta"],
  ["surface changes", "Surface delta"],
  ["touches", "Surface delta"],
  ["size", "Size"],
  ["estimate", "Size"],
  ["effort", "Size"],
  ["goal", "Goal"],
  ["the goal", "Goal"],
]);

/**
 * Headings from the brief shape the plan used before `PROTOCOL.md`. One of
 * these and no protocol heading means the file is a brief in that older shape.
 */
const LEGACY = new Set([
  "seam",
  "what to build",
  "invariants",
  "invariant",
  "mechanism",
  "mechanism, by tier",
  "the mechanism",
  "steps",
  "what this lane leaves out",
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

/** Split a markdown file into headings and the text under each. */
function readHeadings(markdown: string): Heading[] {
  const lines = markdown.split(/\r?\n/);
  const found: { line: number; text: string }[] = [];
  let fenced = false;
  for (const [line, value] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(value)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(value);
    if (match) found.push({ line, text: match[1].trim() });
  }

  return found.map((heading, index) => {
    const next = found[index + 1]?.line ?? lines.length;
    return {
      text: heading.text,
      key: key(heading.text),
      canonical: ALIASES.get(key(heading.text)) ?? null,
      body: lines.slice(heading.line + 1, next).join("\n").trim(),
    };
  });
}

/** A size may be a heading, frontmatter, or the `size: S` line in an old title. */
function declaresSize(markdown: string): boolean {
  return /^\s*(?:[-*]\s*)?size\s*:\s*\S+/im.test(markdown);
}

/** Normalise a verification body so `tests pass`, `The tests pass.` match. */
function verificationWords(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`/g, "")
    .replace(/^\s*[-*+]\s*(?:\[[ xX]\]\s*)?/, "")
    .replace(/[.,;:!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^(?:the|all|our)\s+/, "");
}

/** What is wrong with a verification body, or null when it says what runs. */
function verificationProblem(body: string): string | null {
  const words = verificationWords(body);
  if (words === "") return "Verification is empty; say what runs";
  if (/^(?:tests?|test suite)\s+(?:pass|passes)$/.test(words)) {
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

  for (const heading of headings) {
    if (heading.canonical !== null) sections[heading.canonical] = heading.body;
  }

  const legacy =
    headings.some((heading) => LEGACY.has(heading.key)) &&
    !headings.some((heading) => heading.canonical !== null);
  if (legacy) {
    return {
      ok: true,
      valid: true,
      missing: [],
      missingSections: [],
      invalid: [],
      problems: [],
      sections,
      headings: headings.map((heading) => heading.text),
      legacy: true,
    };
  }

  const missing: Section[] = [];
  const invalid: Section[] = [];
  const problems: string[] = [];

  for (const section of REQUIRED_SECTIONS) {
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
    legacy: false,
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
      deps.out(`ok ${path}${report.legacy ? " (legacy brief)" : ""}`);
    }
  }
  return refused ? 1 : 0;
}

/** Names a caller may use; the parser is the same one. */
export const validateIssue = checkIssue;
export const issueCheck = checkIssue;
