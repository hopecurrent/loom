// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkIssue, checkIssueFile, issueCommand } from "../src/issue.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** One complete task file: the shape `plan/PROTOCOL.md` describes. */
const GOOD: Record<string, string> = {
  Goal: "A session can start from this file.",
  "Definition of done": "- [ ] one observable outcome",
  Verification: "`./checks` runs the parser against five fixtures",
  "Non-goals": "- no model judgement",
  "Surface delta": "new: `src/issue.ts`, `test/issue.test.ts`; changed: `checks`",
  Size: "S",
};

function brief(sections: Record<string, string>): string {
  const body = Object.entries(sections)
    .map(([heading, text]) => `## ${heading}\n\n${text}`)
    .join("\n\n");
  return `# Task: a fixture\n\n${body}\n`;
}

function without(...headings: string[]): string {
  const sections = { ...GOOD };
  for (const heading of headings) delete sections[heading];
  return brief(sections);
}

test("a complete brief passes", () => {
  const report = checkIssue(brief(GOOD));
  assert.equal(report.ok, true);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.invalid, []);
});

test("a Goal section does not replace Size", () => {
  const sections = { ...GOOD };
  delete sections.Size;
  const report = checkIssue(brief({ ...sections, Goal: "A session can start from this file." }));
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ["Size"]);
});

test("four incomplete briefs are refused, one section each", () => {
  const cases = [
    ["Definition of done", "Definition of done"],
    ["Verification", "Verification"],
    ["Non-goals", "Non-goals"],
    ["Surface delta", "Surface delta"],
  ] as const;
  for (const [heading, named] of cases) {
    const report = checkIssue(without(heading));
    assert.equal(report.ok, false, `${heading} should be refused`);
    assert.deepEqual(report.missing, [named]);
    assert.match(report.problems.join("\n"), new RegExp(named));
  }
});

test("every missing section is named, not just the first", () => {
  const report = checkIssue(without("Definition of done", "Non-goals"));
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ["Definition of done", "Non-goals"]);
  assert.match(report.problems.join("\n"), /Definition of done[\s\S]*Non-goals/);
});

test("a size is required when Goal is not the fifth heading", () => {
  const sections = { ...GOOD };
  delete sections.Goal;
  delete sections.Size;
  const report = checkIssue(brief(sections));
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ["Size"]);
});

test("an empty verification is refused", () => {
  const report = checkIssue(brief({ ...GOOD, Verification: "   \n\n" }));
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Verification"));
  assert.match(report.problems.join("\n"), /Verification/);
});

test('a verification that says only "tests pass" is refused', () => {
  for (const text of [
    "tests pass",
    "Tests pass.",
    "the tests pass",
    "`tests pass`",
    "- [x] tests pass",
    "all the tests pass",
    "tests pass locally",
    "tests are green",
  ]) {
    const report = checkIssue(brief({ ...GOOD, Verification: text }));
    assert.equal(report.ok, false, text);
    assert.deepEqual(report.invalid, ["Verification"]);
    assert.match(report.problems.join("\n"), /tests pass/);
  }
});

test("a verification that says what runs is accepted", () => {
  const report = checkIssue(
    brief({ ...GOOD, Verification: "`./checks` runs the suite, and the fixture missing a section fails" }),
  );
  assert.equal(report.ok, true);
});

test("the plan's own task files pass", () => {
  const files = globSync(join(root, "plan/issues/*.md")).sort();
  assert.ok(files.length > 0);
  for (const file of files) {
    const report = checkIssueFile(file);
    assert.equal(report.ok, true, `${file}: ${report.problems.join("; ")}`);
  }
});

test("the command names the file and every missing section, and exits 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-issue-"));
  try {
    const good = join(dir, "good.md");
    const bad = join(dir, "bad.md");
    writeFileSync(good, brief(GOOD));
    writeFileSync(bad, without("Definition of done", "Non-goals"));

    const out: string[] = [];
    const err: string[] = [];
    const status = issueCommand(["check", good, bad], {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });

    assert.equal(status, 1);
    assert.match(out.join("\n"), /ok .*good\.md/);
    assert.match(err.join("\n"), /bad\.md: .*Definition of done.*Non-goals/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the real command line refuses a bad task file with exit 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-issue-cli-"));
  try {
    const bad = join(dir, "bad.md");
    writeFileSync(bad, without("Verification"));
    const ran = spawnSync(process.execPath, [join(root, "src/main.ts"), "issue", "check", bad], {
      encoding: "utf8",
      cwd: root,
    });
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /missing Verification/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a brief with one legacy heading and no required section is refused", () => {
  const report = checkIssue("# Task: x\n\n## Seam\n\nthis file claims a shape, not a brief\n");
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, [
    "Definition of done",
    "Verification",
    "Non-goals",
    "Surface delta",
    "Size",
  ]);
  assert.match(report.problems.join("\n"), /missing Definition of done/);
});

test("a heading inside a fence is not a section", () => {
  const text = "# Task: x\n\n```\n~~~\n## Definition of done\nx\n## Verification\n./checks\n## Non-goals\nx\n## Surface delta\nx\n## Size\nS\n~~~\n```\n";
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, [
    "Definition of done",
    "Verification",
    "Non-goals",
    "Surface delta",
    "Size",
  ]);
});

test("a heading inside an HTML comment is not a section", () => {
  const text = "# Task: x\n\n<!--\n## Definition of done\nx\n## Verification\n./checks\n-->\n";
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Definition of done"));
});

test("a duplicated section is refused", () => {
  const text = brief(GOOD).replace(
    "## Verification",
    "## Verification\n\ntests pass\n\n## Verification",
  );
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.deepEqual(report.invalid, ["Verification"]);
  assert.match(report.problems.join("\n"), /duplicate Verification/);
});

test("a size line outside the front matter is not a size", () => {
  const sections = { ...GOOD };
  delete sections.Size;
  delete sections.Goal;
  for (const suffix of ["\n\nsize: S\n", "\n\n```\nsize: S\n```\n"]) {
    const report = checkIssue(brief(sections) + suffix);
    assert.equal(report.ok, false, suffix);
    assert.deepEqual(report.missing, ["Size"]);
  }
  const front = `---\nsize: S\n---\n\n${brief(sections)}`;
  assert.equal(checkIssue(front).ok, true);
});

test("a fenced command is a verification", () => {
  const report = checkIssue(brief({ ...GOOD, Verification: "```sh\n./checks\n```" }));
  assert.equal(report.ok, true);
});

test("a sub-heading keeps its parent section's body", () => {
  const report = checkIssue(brief({ ...GOOD, Verification: "### what runs\n\n`./checks`\n" }));
  assert.equal(report.ok, true);
});

test("the command refuses a Seam-only file", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-issue-seam-"));
  try {
    const file = join(dir, "seam.md");
    writeFileSync(file, "# Task: x\n\n## Seam\n\nx\n");
    const err: string[] = [];
    const status = issueCommand(["check", file], { out: () => undefined, err: (line) => err.push(line) });
    assert.equal(status, 1);
    assert.match(err.join("\n"), /missing Definition of done/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a closing fence with trailing text or deep indent does not close", () => {
  for (const close of ["``` not a close", "    ```"]) {
    const text = `# Task: x\n\n\`\`\`\n${close}\n## Definition of done\nx\n## Verification\n./checks\n## Non-goals\nx\n## Surface delta\nx\n## Size\nS\n\`\`\`\n`;
    const report = checkIssue(text);
    assert.equal(report.ok, false, close);
    assert.ok(report.missing.includes("Definition of done"));
  }
});

test("a second HTML comment on one line still hides its headings", () => {
  const text = "# Task: x\n\n<!-- a --> <!--\n## Definition of done\nx\n## Verification\n./checks\n-->\n";
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Definition of done"));
});

test("test-and-pass variants with no command are refused", () => {
  for (const text of ["tests passing", "all tests passed", "tests ok", "green", "TBD", "see above", "it works"]) {
    const report = checkIssue(brief({ ...GOOD, Verification: text }));
    assert.equal(report.ok, false, text);
  }
});

test("a required section is a level-two heading", () => {
  const text =
    "# Task: x\n\n### Definition of done\nx\n### Verification\n`./checks`\n### Non-goals\nx\n### Surface delta\nx\n### Size\nS\n";
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Definition of done"));
});

test("a size heading must be S, M, or L", () => {
  const report = checkIssue(brief({ ...GOOD, Size: "TBD" }));
  assert.equal(report.ok, false);
  assert.match(report.problems.join("\n"), /Size must be S, M, or L/);
});

test("a duplicate Size is refused", () => {
  const report = checkIssue(`${brief(GOOD)}\n## Size\n\nM\n`);
  assert.equal(report.ok, false);
  assert.match(report.problems.join("\n"), /duplicate Size/);
});

test("a glob character in a real filename is read literally", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-issue-glob-"));
  try {
    writeFileSync(join(dir, "a[1].md"), "# t\n");
    writeFileSync(join(dir, "a1.md"), brief(GOOD));
    const err: string[] = [];
    const status = issueCommand(["check", join(dir, "a[1].md")], {
      out: () => undefined,
      err: (line) => err.push(line),
    });
    assert.equal(status, 1);
    assert.match(err.join("\n"), /a\[1\]\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a section body that is only a comment is empty", () => {
  const report = checkIssue(brief({ ...GOOD, "Definition of done": "<!-- a plan -->" }));
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Definition of done"));
  const verify = checkIssue(brief({ ...GOOD, Verification: "<!-- `./checks` -->" }));
  assert.equal(verify.ok, false);
  assert.ok(verify.missing.includes("Verification"));
});

test("a code span that names no command is refused", () => {
  const report = checkIssue(brief({ ...GOOD, Verification: "`TBD`" }));
  assert.equal(report.ok, false);
  assert.match(report.problems.join("\n"), /names no command/);
});

test("a runner word in prose is not a command", () => {
  for (const text of ["loom is nice", "a cargo cult", "works on Node.js", "see above"]) {
    assert.equal(checkIssue(brief({ ...GOOD, Verification: text })).ok, false, text);
  }
});

test("a runner invocation in prose is a command", () => {
  for (const text of ["Run ./checks", "make test", "go test ./...", "node --test test/issue.test.ts"]) {
    assert.equal(checkIssue(brief({ ...GOOD, Verification: text })).ok, true, text);
  }
});

test("a heading in front matter is not a section", () => {
  const text = "---\n## Definition of done\nx\n## Verification\n`./checks`\n---\n\n# Task: x\n";
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Definition of done"));
});

test("a heading in <pre> is not a section", () => {
  const text =
    "# Task: x\n\n<pre>\n## Definition of done\nx\n## Verification\n`./checks`\n</pre>\n";
  assert.equal(checkIssue(text).ok, false);
});

test("an inline comment before a heading hides it", () => {
  const text = "# Task: x\n\n<!-- x -->## Definition of done\nx\n";
  assert.equal(checkIssue(text).ok, false);
});

test("an indented size in front matter is not a size", () => {
  const sections = { ...GOOD };
  delete sections.Size;
  const text = `---\n  size: S\n---\n\n${brief(sections)}`;
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Size"));
});

test("a lowercase size is refused", () => {
  for (const size of ["s", "m", "l"]) {
    const report = checkIssue(brief({ ...GOOD, Size: size }));
    assert.equal(report.ok, false, size);
    assert.match(report.problems.join("\n"), /Size must be S, M, or L/);
  }
});

test("a sub-heading under Size keeps the size value", () => {
  const text = brief({ ...GOOD, Size: "S\n\n### why\n\nbecause" });
  assert.equal(checkIssue(text).ok, true);
});

test("a placeholder code span is not a command", () => {
  for (const text of ["`n/a`", "`none/none`", "`and/or`", "`go`", "`make it work`", "`cargo cult`"]) {
    assert.equal(checkIssue(brief({ ...GOOD, Verification: text })).ok, false, text);
  }
});

test("a bare path with an extension is a command", () => {
  for (const text of ["test/issue.test.ts", "plan/measurements.md", "docs/design.md"]) {
    assert.equal(checkIssue(brief({ ...GOOD, Verification: text })).ok, true, text);
  }
});

test("a size with prose after it is refused", () => {
  const report = checkIssue(brief({ ...GOOD, Size: "S\n\nbig" }));
  assert.equal(report.ok, false);
  assert.match(report.problems.join("\n"), /Size must be S, M, or L/);
});

test("front matter closes with trailing spaces, and a size in the body does not count", () => {
  const sections = { ...GOOD };
  delete sections.Size;
  const text = `---\nkey: value\n---  \n\n${brief(sections)}\nsize: S\n`;
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.ok(report.missing.includes("Size"));
  const good = `---\nsize: S\n---  \n\n${brief(sections)}`;
  assert.equal(checkIssue(good).ok, true);
});

test("an inline pre block does not hide the sections after it", () => {
  const text =
    "# Task: x\n\n<pre>x</pre>\n\n## Definition of done\nx\n## Verification\n`./checks`\n## Non-goals\nx\n## Surface delta\nx\n## Size\nS\n";
  assert.equal(checkIssue(text).ok, true);
});

test("a style block hides the headings inside it", () => {
  const text = "# Task: x\n\n<style>\n## Definition of done\nx\n</style>\n";
  assert.equal(checkIssue(text).ok, false);
});

test("a duplicate size in the front matter is refused", () => {
  const text = `---\nsize: S\nsize: M\n---\n\n${brief(GOOD)}`;
  const report = checkIssue(text);
  assert.equal(report.ok, false);
  assert.match(report.problems.join("\n"), /Size must be S, M, or L/);
});

test("an issue marked L is refused, and the refusal says to split it", () => {
  const sections = { ...GOOD, Size: "L" };
  for (const text of [brief(sections), `---\nsize: L\n---\n\n${brief(sections)}`]) {
    const report = checkIssue(text);
    assert.equal(report.ok, false, text);
    assert.match(report.problems.join("\n"), /split/);
  }
});

test("an amended L issue passes, because it is history and does not run", () => {
  const text = `---\nsize: L\n---\n# Task: x\n\nAmended: 0005-2026-12-03-no-large-issues.md—split into 0070 to 0074; this issue does not run\n\n${brief(
    { ...GOOD, Size: "L" },
  )}`;
  const report = checkIssue(text);
  assert.equal(report.ok, true, report.problems.join("; "));
});

test("an issue marked M passes", () => {
  for (const text of [brief({ ...GOOD, Size: "M" }), `---\nsize: M\n---\n\n${brief(GOOD)}`]) {
    assert.equal(checkIssue(text).ok, true);
  }
});
