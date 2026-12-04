// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { land } from "../src/land.ts";

/**
 * Loom lands loom: the remote the lander pushes to has `main` checked out.
 *
 * A non-bare checkout that is the remote has `main` in its working tree, and
 * git refuses a push to the branch it has checked out unless
 * `receive.denyCurrentBranch` says otherwise. `updateInstead` is the setting
 * that lands the push and moves the working tree with it, which is what makes
 * the primary checkout the thing a land leaves current.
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

const CHECKS = "# the repository's own checks\ntest -e README.md\n";

/**
 * A remote with `main` checked out: `owner` is a clone seeded with the checks,
 * and the lander and the branch's clone are made from it. `setting` says
 * whether the checkout accepts a push to the branch it has checked out.
 */
function withCheckout(
  fn: (f: { dir: string; lander: string; owner: string; db: string }) => void,
  setting: boolean,
): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-land-checkout-"));
  try {
    const owner = join(dir, "primary");
    git(dir, "init", "--quiet", "-b", "main", owner);
    mkdirSync(join(owner, ".loom"), { recursive: true });
    writeFileSync(join(owner, ".loom/checks"), CHECKS);
    writeFileSync(join(owner, "README.md"), "app\n");
    git(owner, "add", "-A");
    git(owner, "commit", "--quiet", "-m", "chore(app): start");
    if (setting) git(owner, "config", "receive.denyCurrentBranch", "updateInstead");

    // The lander, and a branch, both cloned from the checkout as their origin.
    const lander = join(dir, "lander");
    git(dir, "clone", "--quiet", owner, lander);
    const agent = join(dir, "agent");
    git(dir, "clone", "--quiet", owner, agent);
    git(agent, "checkout", "--quiet", "-b", "job/a", "origin/main");
    writeFileSync(join(agent, "a.txt"), "a\n");
    git(agent, "add", "-A");
    git(agent, "commit", "--quiet", "-m", "feat(app): a");
    git(agent, "push", "--quiet", "origin", "job/a");

    fn({ dir, lander, owner, db: join(dir, "land.db") });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function landInto(f: { lander: string; db: string }) {
  return land({
    repo: f.lander,
    branch: "job/a",
    db: f.db,
    holder: "test-lander",
    now: () => 1_000,
  });
}

test("a checkout that updates instead: main moves and its working tree holds the new file", () => {
  withCheckout((f) => {
    const before = git(f.owner, "rev-parse", "main");
    const result = landInto(f);
    assert.equal(result.landed, true, result.landed ? "" : `${result.reason}: ${result.detail}`);
    if (!result.landed) return;

    assert.equal(git(f.owner, "rev-parse", "main"), result.landedCommit);
    assert.notEqual(git(f.owner, "rev-parse", "main"), before);
    assert.equal(readFileSync(join(f.owner, "a.txt"), "utf8"), "a\n");
    assert.equal(git(f.owner, "status", "--porcelain"), "", "the checkout is left clean");
  }, true);
});

test("a checkout without the setting refuses the push: push-refused, and main stays", () => {
  withCheckout((f) => {
    const before = git(f.owner, "rev-parse", "main");
    const result = landInto(f);
    assert.equal(result.landed, false);
    if (result.landed) return;
    assert.equal(result.reason, "push-refused");
    assert.match(result.detail, /denyCurrentBranch/);
    assert.equal(git(f.owner, "rev-parse", "main"), before);
    assert.throws(() => readFileSync(join(f.owner, "a.txt"), "utf8"), "the file never arrived");
  }, false);
});
