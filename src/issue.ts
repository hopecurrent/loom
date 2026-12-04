// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The issue gate: the five things a task file must state before a weaver may
 * start. A parser and one result type; the command line only prints it.
 *
 * Every task file states a Definition of done, a Verification, Non-goals and a
 * Surface delta and Size. A file that states one and not the rest is refused,
 * and every missing section is named. A size of `L` is refused too: the issue
 * is split, unless it names an amendment, which means it does not run.
 */

import { existsSync, globSync, readFileSync } from "node:fs";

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
  sections: Partial<Record<Section, string>>;
  /** The headings as they appeared in the file. */
  headings: string[];
}

/** A heading, its level, its canonical section when it names one, and the body under it. */
interface Heading {
  text: string;
  level: number;
  canonical: Section | null;
  body: string;
}

const ALIASES = new Map<string, Section>([
  ["definition of done", "Definition of done"],
  ["verification", "Verification"],
  ["non-goals", "Non-goals"],
  ["non goals", "Non-goals"],
  ["surface delta", "Surface delta"],
  ["size", "Size"],
]);

/** Lowercase, unquote and un-emphasise a heading before matching it. */
function key(text: string): string {
  return text
    .replace(/[`*]/g, "")
    .replace(/[.:;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** A fence opens with three or more backticks or tildes, indented at most three spaces. */
const OPEN_FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
/** A fence closes with the same character and no text after it. */
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function openFence(line: string): { char: string; length: number } | null {
  const match = OPEN_FENCE.exec(line);
  if (match === null) return null;
  const marker = match[2];
  const info = match[3] ?? "";
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0], length: marker.length };
}

function closeFence(line: string): { char: string; length: number } | null {
  const match = CLOSE_FENCE.exec(line);
  return match === null ? null : { char: match[1][0], length: match[1].length };
}

/** Text with every HTML comment removed, and whether a comment runs on. */
function stripComments(line: string, open: boolean): { text: string; open: boolean } {
  let text = "";
  let rest = line;
  let inside = open;
  while (rest !== "") {
    if (inside) {
      const end = rest.indexOf("-->");
      if (end === -1) return { text, open: true };
      rest = rest.slice(end + 3);
      inside = false;
    } else {
      const start = rest.indexOf("<!--");
      if (start === -1) {
        text += rest;
        break;
      }
      text += rest.slice(0, start);
      rest = rest.slice(start + 4);
      inside = true;
    }
  }
  return { text, open: inside };
}

/** A body with every HTML comment removed, so a comment is not content. */
function visible(body: string): string {
  let comment = false;
  return body
    .split(/\r?\n/)
    .map((line) => {
      const stripped = stripComments(line, comment);
      comment = stripped.open;
      return stripped.text;
    })
    .join("\n");
}

/**
 * Split a markdown file into headings and the text under each.
 *
 * A heading in a fence, an HTML comment, front matter, `<pre>` or `<script>`
 * is not a heading. A canonical section is a `##` heading that starts at the
 * line's first character, so a `###` sub-heading cannot stand in for one.
 */
/** The front matter's lines, or undefined when the file has none. */
function frontMatter(markdown: string): string[] | undefined {
  const lines = markdown.split(/\r?\n/);
  if ((lines[0] ?? "").trim() !== "---") return undefined;
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  return close === -1 ? undefined : lines.slice(1, close);
}

function readHeadings(markdown: string): Heading[] {
  const lines = markdown.split(/\r?\n/);
  const found: { line: number; level: number; text: string }[] = [];
  let fence: { char: string; length: number } | null = null;
  let comment = false;
  let html = false;
  const front = frontMatter(markdown);
  const first = front === undefined ? 0 : front.length + 2;

  for (let line = first; line < lines.length; line += 1) {
    const value = lines[line] ?? "";
    if (fence !== null) {
      const close = closeFence(value);
      if (close !== null && close.char === fence.char && close.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    const bare = value.trim().toLowerCase();
    if (html) {
      if (/^<\/(?:pre|script|style|textarea)\b/.test(bare)) html = false;
      continue;
    }
    if (/^<(?:pre|script|style|textarea)\b/.test(bare)) {
      if (!bare.includes("</")) html = true;
      continue;
    }
    const stripped = stripComments(value, comment);
    comment = stripped.open;
    const open = openFence(stripped.text);
    if (open !== null) {
      fence = open;
      continue;
    }
    if (value.includes("<!--")) continue;
    const match = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(stripped.text);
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
      canonical: heading.level === 2 ? (ALIASES.get(key(heading.text)) ?? null) : null,
      body: lines.slice(heading.line + 1, end).join("\n").trim(),
    };
  });
}

/** The front matter's `size:` lines, which are the only place a size may hide. */
function sizeKeys(markdown: string): string[] {
  return (frontMatter(markdown) ?? []).filter((line) => /^size:/.test(line));
}

/**
 * The issue's first lines, front matter included. An `Amended:` line lives
 * here, where a reader already stands, and `plan/AMENDMENTS.md` puts it among
 * the first twelve.
 */
const AMENDED_LINES = 12;

/** Does the issue name an amendment in its first twelve lines? */
function namesAmendment(markdown: string): boolean {
  return markdown
    .split(/\r?\n/)
    .slice(0, AMENDED_LINES)
    .some((line) => /^\s*Amended:\s*\d{4}-\d{4}-\d{2}-\d{2}-\S*\.md/.test(line));
}

/** Normalise a verification body so `tests pass`, `The tests pass.` match. */
function verificationWords(body: string): string {
  return visible(body)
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

/** A body made only of test and pass words, so it says nothing about what runs. */
function bareTestClaim(body: string): boolean {
  const tokens = verificationWords(body).split(" ").filter((token) => token !== "");
  if (tokens.length === 0 || tokens.length > 8) return false;
  const test = new Set(["test", "tests", "suite", "run"]);
  const pass = new Set(["pass", "passes", "passing", "passed", "green", "succeed", "succeeds", "ok"]);
  const filler = new Set(["the", "all", "our", "these", "those", "are", "is", "still", "now", "locally", "here", "and", "they", "it", "works"]);
  return (
    tokens.every((token) => test.has(token) || pass.has(token) || filler.has(token)) &&
    tokens.some((token) => test.has(token)) &&
    tokens.some((token) => pass.has(token))
  );
}

/** A runner, a path, or a script file. A bare word is not a command. */
const RUNNER =
  /^(?:node|npm|npx|pnpm|yarn|pytest|make|go|sh|bash|python3?|cargo|loom|eslint|tsc|deno|bun)\b/;
const SCRIPT = /\.(?:ts|tsx|js|mjs|cjs|sh|py|md|json|ya?ml)$/i;

const SUBCOMMANDS = new Set([
  "test",
  "tests",
  "run",
  "build",
  "check",
  "ci",
  "add",
  "export",
  "report",
  "weaver",
  "land",
  "issue",
  "exec",
  "install",
  "lint",
  "typecheck",
  "nextest",
  "fmt",
  "clippy",
  "version",
]);

function commandLike(text: string): boolean {
  const body = text.trim();
  if (body === "") return false;
  const tokens = body.split(/\s+/);
  const head = tokens[0] ?? "";
  const next = tokens[1];
  if (RUNNER.test(head)) {
    if (next === undefined) return false;
    const sub = next.replace(/[^\w-]/g, "");
    return next.startsWith("-") || SUBCOMMANDS.has(sub) || /[/\\]/.test(next) || SCRIPT.test(next);
  }
  if (/^(?:\.{1,2}\/|~?\/)/.test(head)) return true;
  return /[/\\]/.test(body) && SCRIPT.test(head);
}

/** Does the verification name something a person can run? */
function namesCommand(body: string): boolean {
  const text = visible(body);
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    if (commandLike(match[1] ?? "")) return true;
  }
  for (const match of text.matchAll(/```[a-zA-Z0-9]*\n([\s\S]*?)```/g)) {
    if ((match[1] ?? "").split("\n").some((line) => commandLike(line))) return true;
  }
  if (/(?:^|[\s"'(])\.{1,2}\/[\w./-]+/.test(text)) return true;
  if (/(?:^|[\s"'(])(?:[\w.-]+\/)+[\w.-]+\.(?:ts|tsx|js|mjs|cjs|sh|py|md|json|ya?ml)\b/.test(text)) {
    return true;
  }
  return /(?:^|\n)\s*(?:node|npm|npx|pnpm|yarn|pytest|make|go|sh|bash|python3?|cargo|loom)\s+(?:--?[\w-]+|test|run|build|check|ci|add|export|report|weaver|land|issue)\b/.test(
    text,
  );
}

/** What is wrong with a verification body, or null when it names what runs. */
function verificationProblem(body: string): string | null {
  if (visible(body).trim() === "") return "Verification is empty; say what runs";
  if (bareTestClaim(body)) {
    return 'Verification says only "tests pass"; say what runs and what it proves';
  }
  if (!namesCommand(body)) {
    return "Verification names no command or file; say what runs";
  }
  return null;
}

/**
 * Parse a task file and report whether a weaver may start from it. Every
 * missing section is named, not just the first.
 */
export function parseIssue(markdown: string): IssueReport {
  const headings = readHeadings(markdown);
  const sections: Partial<Record<Section, string>> = {};
  const seen = new Map<Section, number>();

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
    if (body === undefined || visible(body).trim() === "") {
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

  // `Size` is a `## Size` heading with S, M, or L, or an unindented
  // `size: S` line in the front matter. A `Goal` section does not replace it.
  const sizeLines = (sections.Size ?? "").split("\n").map((line) => line.trim());
  const firstLine = sizeLines.findIndex((line) => line !== "");
  const sizeValue = firstLine === -1 ? undefined : sizeLines[firstLine];
  const headingAt = sizeLines.findIndex((line, index) => index > firstLine && line.startsWith("#"));
  const middle = sizeLines
    .slice(firstLine + 1, headingAt === -1 ? sizeLines.length : headingAt)
    .filter((line) => line !== "");
  const sizeClean = sizeValue !== undefined && /^[SML]$/.test(sizeValue) && middle.length === 0;
  const keys = sizeKeys(markdown);
  const frontLine = keys[0] ?? "";
  const frontSize = keys.length === 1 && /^size:[ \t]*[SML][ \t]*$/.test(frontLine);
  const hasSize = sizeClean || frontSize;
  // The size itself, from whichever place stated it.
  const size = sizeClean ? sizeValue : frontSize ? frontLine.slice("size:".length).trim() : undefined;
  let fifthOk = true;
  if (sizeValue !== undefined && !sizeClean) {
    problems.push("Size must be S, M, or L");
    fifthOk = false;
  }
  if (keys.length > 1 || (keys.length === 1 && !frontSize)) {
    problems.push("Size must be S, M, or L");
    fifthOk = false;
  }
  if ((seen.get("Size") ?? 0) > 1) {
    problems.push("duplicate Size");
    fifthOk = false;
  }
  if (!hasSize && !problems.some((problem) => problem.startsWith("Size"))) {
    missing.push("Size");
    problems.push("missing Size");
  }
  // A large issue spent $0.49 and landed no commit; the small ones cost under
  // $0.03 and landed. So an issue is S or M, and L is split. An issue that
  // names an amendment is history and does not run, so its size is not a claim
  // about a run.
  if (size === "L" && !namesAmendment(markdown)) {
    problems.push("Size L is too large; split the issue into S or M issues");
    fifthOk = false;
  }

  const ok = missing.length === 0 && invalid.length === 0 && fifthOk;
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
    if (existsSync(pattern)) {
      found.push(pattern);
    } else if (/[*?[\]]/.test(pattern)) {
      const matches = globSync(pattern).sort();
      found.push(...(matches.length > 0 ? matches : [pattern]));
    } else {
      found.push(pattern);
    }
  }
  return found;
}

/** `loom issue check FILE...`: exit 1 when any file cannot start a weaver. */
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
