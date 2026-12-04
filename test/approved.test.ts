// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  APPROVED_USAGE,
  FrontMatterApproved,
  approvedCommand,
  approvedLine,
} from "../src/approved.ts";

/**
 * Every test builds a real repository in a temp directory and answers from
 * `main`'s commit, because that is the only place an approval may live.
 */

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[name];
  const ran = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env },
  );
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

/** An issue file with the given front matter lines. */
function issue(front: string[], title = "A brief"): string {
  return `---\n${front.join("\n")}\n---\n# ${title}\n\n## Definition of done\n\nit works\n`;
}

interface Fixture {
  repo: string;
  write: (path: string, body: string) => void;
  commit: (message?: string) => string;
}

function withRepo(fn: (f: Fixture) => void, files: Record<string, string> = {}): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-approved-test-"));
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "--quiet", "-b", "main");
  const write = (path: string, body: string): void => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  };
  const commit = (message = "chore(plan): issues"): string => {
    git(repo, "add", "-A");
    git(repo, "commit", "--quiet", "-m", message);
    return git(repo, "rev-parse", "HEAD");
  };
  for (const [path, body] of Object.entries(files)) write(path, body);
  try {
    fn({ repo, write, commit });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function lines(): { out: string[]; err: string[] } {
  return { out: [], err: [] };
}

test("the approved issues come back in id order, with what each states", () => {
  withRepo(
    (f) => {
      f.commit();
      const answer = new FrontMatterApproved().read(f.repo);
      assert.deepEqual(answer.problems, []);
      assert.deepEqual(
        answer.issues.map((issue) => issue.id),
        ["0002", "some-other-name"],
      );
      const [second, later] = answer.issues;
      assert.deepEqual(second, {
        id: "0002",
        task: "plan/issues/0002-b.md",
        blockedBy: ["0001"],
        priority: 5,
        budget: 2,
      });
      // No `id:` line: the id is the number the file name starts with.
      assert.deepEqual(later, {
        id: "some-other-name",
        task: "plan/issues/some-other-name.md",
        blockedBy: ["0010", "0002"],
        priority: 0,
      });
      // The issue with no `approved:` line is not approved.
      assert.ok(!answer.issues.some((issue) => issue.task === "plan/issues/0020-c.md"));
    },
    {
      "plan/issues/0010-a.md": issue(["id: 0010-the-a"]),
      "plan/issues/0002-b.md": issue([
        "approved: 2026-12-03",
        "blocked-by: [0001]",
        "priority: 5",
        "budget: 2",
      ]),
      "plan/issues/some-other-name.md": issue([
        "approved: 2026-12-03",
        "blocked-by: 0010, 0002",
      ]),
      "plan/issues/0020-c.md": issue(["blocked-by: []", "priority: 9"]),
      "README.md": "app\n",
    },
  );
});

test("approval comes from main alone: an uncommitted edit approves nothing", () => {
  withRepo(
    (f) => {
      f.commit();
      assert.deepEqual(new FrontMatterApproved().approved(f.repo), []);
      // The working tree now says approved. Nothing is committed.
      f.write("plan/issues/0003-c.md", issue(["approved: 2026-12-03"]));
      f.write("plan/issues/0002-b.md", issue(["approved: 2026-12-03", "priority: 5"]));
      assert.deepEqual(new FrontMatterApproved().approved(f.repo), []);
    },
    {
      "plan/issues/0002-b.md": issue(["priority: 5"]),
      "plan/issues/0003-c.md": issue([]),
    },
  );
});

test("a malformed date approves nothing, and the adapter names the file", () => {
  withRepo(
    (f) => {
      f.commit();
      const answer = new FrontMatterApproved().read(f.repo);
      assert.deepEqual(answer.issues, []);
      assert.deepEqual(
        answer.problems.map((problem) => problem.file).sort(),
        [
          "plan/issues/0004-d.md",
          "plan/issues/0005-e.md",
          "plan/issues/0006-f.md",
          "plan/issues/0007-g.md",
        ],
      );
      assert.match(answer.problems[0]?.problem ?? "", /YYYY-MM-DD/);
    },
    {
      "plan/issues/0004-d.md": issue(["approved: 03/12/2026"]),
      "plan/issues/0005-e.md": issue(["approved: tomorrow"]),
      "plan/issues/0006-f.md": issue(["approved: 2026-12-03T10:00:00Z"]),
      "plan/issues/0007-g.md": issue(["approved:"]),
    },
  );
});

test("the base is the branch the owner commits to, and a missing one approves nothing", () => {
  withRepo(
    (f) => {
      f.commit();
      const answer = new FrontMatterApproved({ base: "no-such-branch" }).read(f.repo);
      assert.deepEqual(answer, { issues: [], problems: [] });
    },
    { "plan/issues/0002-b.md": issue(["approved: 2026-12-03"]) },
  );
});

test("loom approved prints one line per issue and exits 0", () => {
  withRepo(
    (f) => {
      f.commit();
      const io = lines();
      assert.equal(approvedCommand([`--repo=${f.repo}`], { out: (l) => io.out.push(l), err: (l) => io.err.push(l) }), 0);
      assert.deepEqual(io.err, []);
      assert.equal(io.out.length, 2);
      assert.match(io.out[0] ?? "", /^0002\t.*plan\/issues\/0002-b\.md$/);
      assert.match(io.out[1] ?? "", /^0010\t/);
      assert.equal(
        approvedLine({ id: "0010", task: "plan/issues/0010-a.md", blockedBy: [], priority: 0 }),
        "0010\tpriority=0\tbudget=-\tblocked-by=-\tplan/issues/0010-a.md",
      );
    },
    {
      "plan/issues/0002-b.md": issue(["approved: 2026-12-03", "budget: 1"]),
      "plan/issues/0010-a.md": issue(["approved: 2026-12-04"]),
    },
  );
});

test("loom approved exits 2 with no --repo", () => {
  const io = lines();
  assert.equal(approvedCommand([], { out: (l) => io.out.push(l), err: (l) => io.err.push(l) }), 2);
  assert.deepEqual(io.err, [APPROVED_USAGE]);
  assert.deepEqual(io.out, []);
});

test("the command line reaches the verb", () => {
  withRepo(
    (f) => {
      f.commit();
      const ran = spawnSync(
        process.execPath,
        [join(root, "src/main.ts"), "approved", `--repo=${f.repo}`],
        { encoding: "utf8" },
      );
      assert.equal(ran.status, 0, ran.stderr);
      assert.match(ran.stdout, /^0002\t/);
      const missing = spawnSync(process.execPath, [join(root, "src/main.ts"), "approved"], {
        encoding: "utf8",
      });
      assert.equal(missing.status, 2);
    },
    { "plan/issues/0002-b.md": issue(["approved: 2026-12-03"]) },
  );
});
