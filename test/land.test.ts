// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { land, landCommand, LandDb, parseChecks } from "../src/land.ts";
import type { LandOptions, LandResult } from "../src/land.ts";

/**
 * Every test builds a real origin and real clones in a temp directory. What
 * is asserted is where `main` is afterwards, because that is what land is for.
 */

function git(cwd: string, ...args: string[]): string {
  // A hook runs the checks with GIT_DIR and GIT_INDEX_FILE set; they must not reach here.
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

const TRAILER = "\n\ncharacter: flax";

/** `a.txt` and `b.txt` may each exist; both together is the failure. */
const CHECKS = "# the repository's own checks\ntest ! -e a.txt || test ! -e b.txt\n";

interface Fixture {
  dir: string;
  origin: string;
  lander: string;
  db: string;
  clock: { now: number };
  /** A fresh clone, as an agent's worktree. */
  agent: (name: string) => string;
  commit: (clone: string, files: Record<string, string>, message?: string) => string;
  /** Start a branch from main in `clone`, commit `files`, and push it. */
  branch: (name: string, files: Record<string, string>, message?: string) => string;
  opts: (branch: string, extra?: Partial<LandOptions>) => LandOptions;
  mainTree: () => string;
  mainHead: () => string;
}

function withFixture(fn: (f: Fixture) => void, checks: string = CHECKS): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-land-test-"));
  const origin = join(dir, "origin.git");
  git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
  const seed = join(dir, "seed");
  git(dir, "clone", "--quiet", origin, seed);
  git(seed, "checkout", "--quiet", "-b", "main");
  const clock = { now: 1_000 };

  const commit = (clone: string, files: Record<string, string>, message = `feat(app): change${TRAILER}`) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(clone, path)), { recursive: true });
      writeFileSync(join(clone, path), body);
    }
    git(clone, "add", "-A");
    git(clone, "commit", "--quiet", "-m", message);
    return git(clone, "rev-parse", "HEAD");
  };

  commit(seed, { ".loom/checks": checks, "README.md": "app\n" }, `chore(app): start${TRAILER}`);
  git(seed, "push", "--quiet", "origin", "main");

  const lander = join(dir, "lander");
  git(dir, "clone", "--quiet", origin, lander);

  const fixture: Fixture = {
    dir,
    origin,
    lander,
    db: join(dir, "land.db"),
    clock,
    agent: (name) => {
      const path = join(dir, name);
      git(dir, "clone", "--quiet", origin, path);
      return path;
    },
    commit,
    branch: (name, files, message) => {
      const clone = fixture.agent(`agent-${name}`);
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
      character: "flax",
      now: () => clock.now,
      ...extra,
    }),
    mainTree: () => git(origin, "rev-parse", "main^{tree}"),
    mainHead: () => git(origin, "rev-parse", "main"),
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

function landed(result: LandResult): Extract<LandResult, { landed: true }> {
  if (!result.landed) assert.fail(`${result.reason}: ${result.detail}`);
  return result;
}

test("a green branch lands: main moves to the tree the checks saw", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    const result = landed(land(f.opts("job/a")));
    assert.equal(f.mainHead(), result.landedCommit);
    assert.equal(f.mainTree(), result.testedTree);
    assert.deepEqual(result.passed, ["test ! -e a.txt || test ! -e b.txt"]);

    const db = LandDb.open(f.db);
    const [row] = db.records();
    db.close();
    assert.equal(row?.outcome, "landed");
    assert.equal(row?.testedTree, result.testedTree);
    assert.equal(row?.landedCommit, result.landedCommit);
  });
});

test("a branch that is behind main lands as a merge commit with main as a parent", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    const other = f.agent("other");
    f.commit(other, { "docs.md": "docs\n" });
    git(other, "push", "--quiet", "origin", "main");
    const before = f.mainHead();

    const result = landed(land(f.opts("job/a")));
    const parents = git(f.origin, "rev-list", "--parents", "-n", "1", result.landedCommit).split(" ");
    assert.equal(parents.length, 3);
    assert.ok(parents.includes(before), "main's old head is a parent: a fast-forward of main");
    assert.equal(git(f.origin, "show", "main:docs.md"), "docs");
    assert.match(git(f.origin, "log", "-1", "--format=%B", "main"), /character: flax/);
  });
});

test("two branches that pass alone and fail together: the second is rejected and main stays", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    f.branch("job/b", { "b.txt": "b\n" });

    // Each passes alone: the repository's own check run on the branch tree.
    for (const name of ["job/a", "job/b"]) {
      const probe = f.agent(`probe-${name.slice(-1)}`);
      git(probe, "checkout", "--quiet", name);
      assert.equal(spawnSync("sh", ["-c", "test ! -e a.txt || test ! -e b.txt"], { cwd: probe }).status, 0);
    }

    landed(land(f.opts("job/a")));
    const afterA = f.mainHead();

    const second = refused(land(f.opts("job/b")));
    assert.equal(second.reason, "checks-failed");
    assert.equal(second.failedCheck, "test ! -e a.txt || test ! -e b.txt");
    assert.equal(f.mainHead(), afterA, "nothing was pushed");

    const db = LandDb.open(f.db);
    const rows = db.records();
    db.close();
    assert.equal(rows.length, 2);
    assert.equal(rows[1]?.outcome, "rejected");
    assert.equal(rows[1]?.reason, "checks-failed");
    assert.equal(rows[1]?.failedCheck, "test ! -e a.txt || test ! -e b.txt");
    assert.ok(rows[1]?.testedTree, "the merged tree that failed is recorded");
  });
});

test("the checks are read from main: a diff that edits them is refused", () => {
  withFixture((f) => {
    f.branch("job/weak", { "a.txt": "a\n", ".loom/checks": "true\n" });
    const result = refused(land(f.opts("job/weak")));
    assert.equal(result.reason, "policy");
    assert.match(result.detail, /\.loom\/checks/);
    assert.equal(git(f.origin, "show", "main:.loom/checks"), CHECKS.trim());
  });
});

test("workflows and the checks script are policy too", () => {
  withFixture((f) => {
    f.branch("job/wf", { ".github/workflows/checks.yml": "on: push\n" });
    assert.equal(refused(land(f.opts("job/wf"))).reason, "policy");
    f.branch("job/script", { checks: "#!/bin/sh\ntrue\n" });
    assert.equal(refused(land(f.opts("job/script"))).reason, "policy");
  });
});

test("main's checks run, not the ones in the branch's own tree", () => {
  withFixture((f) => {
    // The branch is cut before main tightens its checks. The merged tree has
    // the new checks; the branch's own tree never had them.
    f.branch("job/a", { "a.txt": "a\n" });
    const other = f.agent("owner");
    f.commit(other, { ".loom/checks": `${CHECKS}test ! -e a.txt\n` });
    git(other, "push", "--quiet", "origin", "main");
    const before = f.mainHead();

    const result = refused(land(f.opts("job/a")));
    assert.equal(result.reason, "checks-failed");
    assert.equal(result.failedCheck, "test ! -e a.txt");
    assert.equal(f.mainHead(), before);
  });
});

test("a merge conflict fails the land with a named reason and the files", () => {
  withFixture((f) => {
    f.branch("job/a", { "README.md": "from the branch\n" });
    const other = f.agent("other");
    f.commit(other, { "README.md": "from main\n" });
    git(other, "push", "--quiet", "origin", "main");
    const before = f.mainHead();

    const result = refused(land(f.opts("job/a")));
    assert.equal(result.reason, "conflict");
    assert.match(result.detail, /README\.md/);
    assert.equal(f.mainHead(), before);
  });
});

test("red checks push nothing, and the lock is free afterwards", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    f.branch("job/b", { "b.txt": "b\n", "a.txt": "a\n" });
    const before = f.mainHead();
    assert.equal(refused(land(f.opts("job/b"))).reason, "checks-failed");
    assert.equal(f.mainHead(), before);
    landed(land(f.opts("job/a")));
  });
});

test("main moves between test and push: the land is retried, and the checks run again", () => {
  withFixture((f) => {
    const log = join(f.dir, "runs.log");
    process.env.LAND_TEST_LOG = log;
    try {
      f.branch("job/a", { "a.txt": "a\n" });
      const other = f.agent("other");
      let moved = false;
      const result = landed(
        land(
          f.opts("job/a", {
            beforePush: () => {
              if (moved) return;
              moved = true;
              f.commit(other, { "docs.md": "docs\n" });
              git(other, "push", "--quiet", "origin", "main");
            },
          }),
        ),
      );
      assert.equal(result.attempts, 2);
      assert.equal(git(f.origin, "show", "main:docs.md"), "docs", "the newer commit survives");
      assert.equal(f.mainTree(), result.testedTree, "the tree that landed is the tree last tested");
      assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2, "the checks ran on each merge");
    } finally {
      delete process.env.LAND_TEST_LOG;
    }
  }, `${CHECKS}echo ran >> "$LAND_TEST_LOG"\n`);
});

test("the retry retests: a main that moved to break the combination is caught", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    const other = f.agent("other");
    let moved = false;
    const result = refused(
      land(
        f.opts("job/a", {
          beforePush: () => {
            if (moved) return;
            moved = true;
            f.commit(other, { "b.txt": "b\n" });
            git(other, "push", "--quiet", "origin", "main");
          },
        }),
      ),
    );
    assert.equal(result.reason, "checks-failed");
    assert.equal(git(f.origin, "show", "main:b.txt"), "b");
    assert.throws(() => git(f.origin, "show", "main:a.txt"), "a.txt never reached main");
  });
});

test("a main that keeps moving is refused after the attempts, never force-pushed", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    const other = f.agent("other");
    let n = 0;
    const result = refused(
      land(
        f.opts("job/a", {
          maxAttempts: 2,
          beforePush: () => {
            n += 1;
            f.commit(other, { [`n${n}.md`]: "n\n" });
            git(other, "push", "--quiet", "origin", "main");
          },
        }),
      ),
    );
    assert.equal(result.reason, "moved");
    assert.equal(n, 2);
    assert.throws(() => git(f.origin, "show", "main:a.txt"));
    assert.equal(git(f.origin, "show", "main:n2.md"), "n");
  });
});

test("a commit with no character trailer is refused, and the error names the character", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" }, "feat(app): no trailer here");
    const before = f.mainHead();
    const result = refused(land(f.opts("job/a", { character: "flax" })));
    assert.equal(result.reason, "no-character");
    assert.match(result.detail, /character:/);
    assert.match(result.detail, /flax/);
    assert.match(result.detail, /no trailer here/);
    assert.equal(f.mainHead(), before);
  });
});

test("a missing branch and a branch already in main are named", () => {
  withFixture((f) => {
    assert.equal(refused(land(f.opts("job/nope"))).reason, "missing-branch");
    f.branch("job/a", { "a.txt": "a\n" });
    landed(land(f.opts("job/a")));
    assert.equal(refused(land(f.opts("job/a"))).reason, "nothing-to-land");
  });
});

test("a repository with no checks on main is never landed on", () => {
  withFixture(
    (f) => {
      f.branch("job/a", { "a.txt": "a\n" });
      const before = f.mainHead();
      assert.equal(refused(land(f.opts("job/a"))).reason, "no-checks");
      assert.equal(f.mainHead(), before);
    },
    "# nothing\n",
  );
});

test("a second lander is refused while the first holds the lock, and nothing is pushed", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    const first = LandDb.open(f.db);
    const token = first.take(f.origin, "lander-one", 10_000, f.clock.now);
    assert.equal(token, 1);

    const before = f.mainHead();
    const result = refused(land(f.opts("job/a")));
    assert.equal(result.reason, "locked");
    assert.match(result.detail, /lander-one/);
    assert.equal(f.mainHead(), before);

    first.release(f.origin, token ?? 0);
    landed(land(f.opts("job/a")));
    first.close();
  });
});

test("the lock row: exclusive, inclusive expiry, and a stale holder cannot release or push", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-lock-"));
  try {
    const one = LandDb.open(join(dir, "land.db"));
    const two = LandDb.open(join(dir, "land.db"));
    assert.equal(one.take("repo", "one", 100, 1_000), 1);
    assert.equal(two.take("repo", "two", 100, 1_050), null, "held");
    assert.equal(two.take("other-repo", "two", 100, 1_050), 1, "another repository is independent");
    assert.equal(one.holds("repo", 1, 1_099), true);
    assert.equal(one.holds("repo", 1, 1_100), false, "at until it is already too late");
    assert.equal(two.take("repo", "two", 100, 1_100), 2, "at until the lock may be taken");
    assert.equal(one.holds("repo", 1, 1_101), false, "the takeover advanced the token");
    one.release("repo", 1);
    assert.equal(one.take("repo", "one", 100, 1_150), null, "a stale release freed nothing");
    two.release("repo", 2);
    assert.equal(one.take("repo", "one", 100, 1_150), 3);
    one.close();
    two.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock that expires during the checks stops the push", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    const before = f.mainHead();
    const result = refused(
      land(
        f.opts("job/a", {
          lockTtlMs: 100,
          beforePush: () => {
            f.clock.now += 100;
          },
        }),
      ),
    );
    assert.equal(result.reason, "lock-lost");
    assert.equal(f.mainHead(), before);
  });
});

test("the lander's clone is left clean: no merge in progress, no worktree left behind", () => {
  withFixture((f) => {
    f.branch("job/a", { "README.md": "from the branch\n" });
    const other = f.agent("other");
    f.commit(other, { "README.md": "from main\n" });
    git(other, "push", "--quiet", "origin", "main");
    refused(land(f.opts("job/a")));
    assert.equal(git(f.lander, "status", "--porcelain"), "");
    assert.equal(git(f.lander, "worktree", "list").split("\n").length, 1);
  });
});

test("parseChecks: one command per line, comments and blanks skipped", () => {
  assert.deepEqual(parseChecks("# a\n\n  npm test  \nnpm run lint\n"), ["npm test", "npm run lint"]);
});

test("loom land: exit codes and one line each", () => {
  withFixture((f) => {
    f.branch("job/a", { "a.txt": "a\n" });
    const out: string[] = [];
    const err: string[] = [];
    const deps = { now: () => f.clock.now, out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
    const base = [`--repo=${f.lander}`, `--db=${f.db}`, "--character=flax"];

    assert.equal(landCommand([], deps), 2);
    assert.equal(landCommand(["job/a", "job/b"], deps), 2);
    assert.equal(landCommand(["job/nope", ...base], deps), 1);
    assert.match(err.at(-1) ?? "", /missing-branch/);
    assert.equal(landCommand(["job/a", ...base], deps), 0);
    assert.match(out.at(-1) ?? "", /^landed job\/a as [0-9a-f]{40}/);
    assert.ok(existsSync(f.db));
    assert.equal(readFileSync(join(f.lander, "README.md"), "utf8"), "app\n");
  });
});
