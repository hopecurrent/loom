// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { approvalsChanged, land } from "../src/land.ts";
import type { LandOptions, LandResult } from "../src/land.ts";

/**
 * Approval is policy: a run cannot approve its own work. Every test builds a
 * real origin and real clones and asserts where `main` is afterwards, because
 * an unmoved `main` is what the refusal means.
 */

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

const CHECKS = "# the repository's own checks\ntrue\n";

const BRIEF = `---\nid: 0002-a-brief\nblocked-by: []\n---\n# A brief\n\n## Definition of done\n\nit works\n`;

const APPROVED_BRIEF = `---\nid: 0002-a-brief\napproved: 2026-12-03\nblocked-by: []\n---\n# A brief\n\n## Definition of done\n\nit works\n`;

interface Fixture {
  dir: string;
  origin: string;
  lander: string;
  db: string;
  clock: { now: number };
  commit: (clone: string, files: Record<string, string>, message?: string) => string;
  /** Start a branch from main in a fresh clone, commit `files`, and push it. */
  branch: (name: string, files: Record<string, string>, message?: string) => string;
  opts: (branch: string, extra?: Partial<LandOptions>) => LandOptions;
  mainHead: () => string;
  mainTree: () => string;
}

function withFixture(fn: (f: Fixture) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-approved-policy-"));
  const origin = join(dir, "origin.git");
  git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
  const seed = join(dir, "seed");
  git(dir, "clone", "--quiet", origin, seed);
  git(seed, "checkout", "--quiet", "-b", "main");
  const clock = { now: 1_000 };

  const commit = (clone: string, files: Record<string, string>, message = "feat(app): change") => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(clone, path)), { recursive: true });
      writeFileSync(join(clone, path), body);
    }
    git(clone, "add", "-A");
    git(clone, "commit", "--quiet", "-m", message);
    return git(clone, "rev-parse", "HEAD");
  };

  commit(seed, { ".loom/checks": CHECKS, "plan/issues/0002-a-brief.md": BRIEF, "README.md": "app\n" });
  git(seed, "push", "--quiet", "origin", "main");

  const lander = join(dir, "lander");
  git(dir, "clone", "--quiet", origin, lander);

  const fixture: Fixture = {
    dir,
    origin,
    lander,
    db: join(dir, "land.db"),
    clock,
    commit,
    branch: (name, files, message) => {
      const clone = join(dir, `agent-${name}`);
      git(dir, "clone", "--quiet", origin, clone);
      git(clone, "checkout", "--quiet", "-b", name, "origin/main");
      const sha = commit(clone, files, message);
      git(clone, "push", "--quiet", "origin", name);
      return sha;
    },
    opts: (branch, extra = {}) => ({
      repo: lander,
      branch,
      db: join(dir, "land.db"),
      holder: "test-lander",
      now: () => clock.now,
      ...extra,
    }),
    mainHead: () => git(origin, "rev-parse", "main"),
    mainTree: () => git(origin, "rev-parse", "main^{tree}"),
  };

  try {
    fn(fixture);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function refused(result: LandResult): Extract<LandResult, { landed: false }> {
  if (result.landed) assert.fail("expected a refusal");
  return result;
}

test("a run cannot approve work: the diff is refused and main does not move", () => {
  withFixture((f) => {
    const before = f.mainHead();
    const tree = f.mainTree();
    f.branch("job/approve", { "plan/issues/0002-a-brief.md": APPROVED_BRIEF });

    const result = refused(land(f.opts("job/approve")));
    assert.equal(result.reason, "policy");
    assert.match(result.detail, /approved:/);
    assert.match(result.detail, /plan\/issues\/0002-a-brief\.md/);
    assert.equal(f.mainHead(), before, "main did not move");
    assert.equal(f.mainTree(), tree, "main's tree did not move");
    assert.match(git(f.origin, "show", "main:plan/issues/0002-a-brief.md"), /^---\nid: 0002/m);
  });
});

test("a new issue file carrying an approval is refused too", () => {
  withFixture((f) => {
    const before = f.mainHead();
    f.branch("job/new", { "plan/issues/0003-b-brief.md": APPROVED_BRIEF });
    const result = refused(land(f.opts("job/new")));
    assert.equal(result.reason, "policy");
    assert.match(result.detail, /plan\/issues\/0003-b-brief\.md/);
    assert.equal(f.mainHead(), before);
  });
});

test("removing an approval is a change to it: refused", () => {
  withFixture((f) => {
    // The owner approves outside the gate, on main.
    const owner = join(f.dir, "owner");
    git(f.dir, "clone", "--quiet", f.origin, owner);
    f.commit(owner, { "plan/issues/0002-a-brief.md": APPROVED_BRIEF }, "chore(plan): approve");
    git(owner, "push", "--quiet", "origin", "main");
    const before = f.mainHead();
    assert.match(git(f.origin, "show", "main:plan/issues/0002-a-brief.md"), /approved: 2026-12-03/);

    f.branch("job/revoke", { "plan/issues/0002-a-brief.md": BRIEF });
    const result = refused(land(f.opts("job/revoke")));
    assert.equal(result.reason, "policy");
    assert.equal(f.mainHead(), before);
    assert.match(git(f.origin, "show", "main:plan/issues/0002-a-brief.md"), /approved: 2026-12-03/);
  });
});

test("an issue edit with no approval line is not policy", () => {
  withFixture((f) => {
    // The same file, one prose line changed: the diff says nothing about approval.
    const body = BRIEF.replace("it works", "it works, and it says so");
    f.branch("job/prose", { "plan/issues/0002-a-brief.md": body });
    git(f.lander, "fetch", "--quiet", "origin");
    const changed = approvalsChanged(f.lander, "origin/main", "origin/job/prose");
    assert.deepEqual(changed, []);
    const result = land(f.opts("job/prose"));
    assert.equal(result.landed, true, result.landed ? "" : `${result.reason}: ${result.detail}`);
  });
});

test("approvalsChanged names only the files whose approval line moved", () => {
  withFixture((f) => {
    f.branch("job/two", {
      "plan/issues/0002-a-brief.md": APPROVED_BRIEF,
      "plan/issues/0004-d-brief.md": `---\nid: 0004\n---\n# Another\n`,
    });
    git(f.lander, "fetch", "--quiet", "origin");
    assert.deepEqual(approvalsChanged(f.lander, "origin/main", "origin/job/two"), [
      "plan/issues/0002-a-brief.md",
    ]);
  });
});
