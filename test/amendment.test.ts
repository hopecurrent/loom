// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { amendmentCommand, checkAmendments, laneState, readAmendment } from "../src/amendment.ts";

const NOW = new Date("2026-12-01T12:00:00Z");

/** A plan directory with the issues, amendments and lanes a fixture needs. */
function withPlan(
  files: Record<string, string>,
  fn: (dir: string) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-amendment-"));
  try {
    mkdirSync(join(dir, "plan/issues"), { recursive: true });
    mkdirSync(join(dir, "plan/amendments"), { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      writeFileSync(join(dir, path), text);
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const AMENDMENT = `---
affects: [0011]
owner: the owner
expires: 0011
status: applied
---
# Price is paused

## What the tree said

The cost comes from the ledger.

## What it says now

The measurement records time only.

## What each issue does

Nothing; this governs the cost clause.
`;

const ISSUE = `---
id: 0011-measure
---
Amended: 0001-2026-12-01-price-is-paused.md — cost deferred

# Task: measure

## Definition of done

Time and the verdict.
`;

function check(dir: string, now = NOW) {
  return checkAmendments({
    amendments: [join(dir, "plan/amendments/0001-2026-12-01-price-is-paused.md")],
    issuesDir: join(dir, "plan/issues"),
    lanes: join(dir, "LANES.md"),
    now,
  });
}

test("a pair that holds together passes", () => {
  withPlan(
    {
      "plan/issues/0011-measure.md": ISSUE,
      "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT,
      "LANES.md": "| id | what | whose | state | waits on | branch | doc |\n|---|---|---|---|---|---|---|\n| 0011 | measure | session | open | — | — | x.md |\n",
    },
    (dir) => assert.deepEqual(check(dir), []),
  );
});

test("an issue that does not name the amendment is refused", () => {
  withPlan(
    {
      "plan/issues/0011-measure.md": ISSUE.replace(/Amended: .*\n/, ""),
      "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT,
      "LANES.md": "| id | what | whose | state | waits on | branch | doc |\n|---|---|---|---|---|---|---|\n| 0011 | measure | session | open | — | — | x.md |\n",
    },
    (dir) => {
      const problems = check(dir);
      assert.equal(problems.length, 1);
      assert.match(problems[0]?.problem ?? "", /does not name 0001-2026-12-01-price-is-paused\.md/);
    },
  );
});

test("a term is refused for each thing it does not state", () => {
  for (const [name, text, pattern] of [
    ["owner", AMENDMENT.replace("owner: the owner\n", ""), /no owner/],
    ["expiry", AMENDMENT.replace("expires: 0011\n", ""), /no expiry/],
    ["affects", AMENDMENT.replace("affects: [0011]\n", "affects: []\n"), /affects names no issue/],
    ["status", AMENDMENT.replace("status: applied", "status: maybe"), /status maybe/],
    ["section", AMENDMENT.replace("## What it says now", "## Afterwards"), /missing "What it says now"/],
  ] as const) {
    withPlan(
      { "plan/issues/0011-measure.md": ISSUE, "plan/amendments/0001-2026-12-01-price-is-paused.md": text },
      (dir) => {
        const problems = check(dir).map((problem) => problem.problem);
        assert.ok(
          problems.some((problem) => pattern.test(problem)),
          `${name}: expected ${pattern}, got ${JSON.stringify(problems)}`,
        );
      },
    );
  }
});

test("an amendment that names an issue with no file is refused", () => {
  withPlan(
    {
      "plan/issues/0011-measure.md": ISSUE,
      "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT.replace("[0011]", "[0011, 0099]"),
    },
    (dir) => {
      const problems = check(dir).map((problem) => problem.problem);
      assert.ok(problems.some((problem) => /0099\*\.md does not exist/.test(problem)));
    },
  );
});

test("an expiry by date has arrived or not, against the clock the caller passes", () => {
  const dated = AMENDMENT.replace("expires: 0011", "expires: 2026-11-01");
  withPlan(
    { "plan/issues/0011-measure.md": ISSUE, "plan/amendments/0001-2026-12-01-price-is-paused.md": dated },
    (dir) => {
      assert.match(check(dir)[0]?.problem ?? "", /expired on 2026-11-01/);
      assert.deepEqual(check(dir, new Date("2026-10-01T00:00:00Z")), []);
    },
  );
});

test("an expiry by lane fails once the lane is done", () => {
  const lanes = (state: string): string =>
    `| id | what | whose | state | waits on | branch | doc |\n|---|---|---|---|---|---|---|\n| 0011 | measure | session | ${state} | — | — | x.md |\n`;
  withPlan(
    {
      "plan/issues/0011-measure.md": ISSUE,
      "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT,
      "LANES.md": lanes("done"),
    },
    (dir) => assert.match(check(dir)[0]?.problem ?? "", /outlived 0011/),
  );
  withPlan(
    {
      "plan/issues/0011-measure.md": ISSUE,
      "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT,
      "LANES.md": lanes("open"),
    },
    (dir) => assert.deepEqual(check(dir), []),
  );
});

test("a closed amendment needs no header in the issue it changed", () => {
  withPlan(
    {
      "plan/issues/0011-measure.md": ISSUE.replace(/Amended: .*\n/, ""),
      "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT.replace("status: applied", "status: closed"),
    },
    (dir) => assert.deepEqual(check(dir), []),
  );
});

test("a closed amendment is history, so its expiry is not a fault", () => {
  withPlan(
    {
      "plan/issues/0011-measure.md": ISSUE,
      "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT.replace("status: applied", "status: closed")
        .replace("expires: 0011", "expires: 2026-11-01"),
    },
    (dir) => assert.deepEqual(check(dir), []),
  );
});

test("a file with no front matter is refused by name", () => {
  withPlan(
    { "plan/amendments/0001-2026-12-01-price-is-paused.md": "# no terms\n" },
    (dir) => assert.match(check(dir)[0]?.problem ?? "", /no front matter/),
  );
});

test("readAmendment returns terms, not prose", () => {
  withPlan(
    { "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT },
    (dir) => {
      const parsed = readAmendment(join(dir, "plan/amendments/0001-2026-12-01-price-is-paused.md"));
      assert.ok(!("problem" in parsed));
      assert.deepEqual(parsed.affects, ["0011"]);
      assert.equal(parsed.status, "applied");
      assert.equal(parsed.expires, "0011");
      assert.match(parsed.sections["What it says now"] ?? "", /time only/);
    },
  );
});

test("laneState reads the state cell of one row", () => {
  withPlan(
    { "LANES.md": "| id | what | whose | state | waits on | branch | doc |\n|---|---|---|---|---|---|---|\n| 0011 | measure | session | waiting | 0009 | — | x.md |\n" },
    (dir) => {
      assert.equal(laneState(join(dir, "LANES.md"), "0011"), "waiting");
      assert.equal(laneState(join(dir, "LANES.md"), "0012"), undefined);
      assert.equal(laneState(join(dir, "nothing.md"), "0011"), undefined);
    },
  );
});

test("the command line: one line per problem, and exit codes", () => {
  withPlan(
    { "plan/issues/0011-measure.md": ISSUE, "plan/amendments/0001-2026-12-01-price-is-paused.md": AMENDMENT },
    (dir) => {
      const file = join(dir, "plan/amendments/0001-2026-12-01-price-is-paused.md");
      const out: string[] = [];
      const err: string[] = [];
      const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
      const base = ["--issues=" + join(dir, "plan/issues"), "--lanes=" + join(dir, "LANES.md")];
      assert.equal(amendmentCommand(["check", file, ...base], io, () => NOW), 0);
      assert.deepEqual(out, [`ok ${file}`]);
      assert.deepEqual(err, []);
      const usage: string[] = [];
      assert.equal(
        amendmentCommand([], { out: () => undefined, err: (line: string) => usage.push(line) }, () => NOW),
        2,
      );
      assert.equal(usage.length, 1);

      const retired = join(dir, "plan/amendments/0002-2026-12-01-late.md");
      writeFileSync(retired, AMENDMENT.replace("expires: 0011", "expires: 2026-01-01"));
      const again: string[] = [];
      assert.equal(
        amendmentCommand(["check", retired, ...base], { out: () => undefined, err: (line: string) => again.push(line) }, () => NOW),
        1,
      );
      assert.ok(again.some((line) => /expired on 2026-01-01/.test(line)), JSON.stringify(again));
      assert.ok(again.some((line) => /does not name 0002-2026-12-01-late\.md/.test(line)));
    },
  );
});
