// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalForge } from "../src/forge.ts";

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"]) {
  delete ENV[name];
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: ENV }).trim();
}

test("the local forge pushes the candidate and lands it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-forge-"));
  try {
    const origin = join(dir, "origin.git");
    const seed = join(dir, "seed");
    const repo = join(dir, "repo");
    git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
    git(dir, "clone", "--quiet", origin, seed);
    git(seed, "checkout", "--quiet", "-b", "main");
    mkdirSync(join(seed, ".loom"), { recursive: true });
    writeFileSync(join(seed, ".loom/checks"), "true\n");
    writeFileSync(join(seed, "README.md"), "base\n");
    git(seed, "add", "-A");
    git(seed, "commit", "--quiet", "-m", "chore: start");
    git(seed, "push", "--quiet", "origin", "main");
    git(dir, "clone", "--quiet", origin, repo);

    git(repo, "checkout", "--quiet", "-b", "job/a");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git(repo, "add", "a.txt");
    git(repo, "commit", "--quiet", "-m", "feat: a");

    const forge = new LocalForge({ cwd: dir, env: ENV, now: () => Date.now(), db: join(dir, "land.db") });
    await forge.submit({ repo, branch: "job/a" });
    assert.equal(git(origin, "rev-parse", "refs/heads/job/a").length, 40);

    const verdict = await forge.land({ repo, branch: "job/a" });
    assert.equal(verdict.landed, true, JSON.stringify(verdict));
    assert.equal(git(origin, "show", "main:a.txt"), "a");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a branch the remote does not have is refused at submit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-forge-"));
  try {
    const origin = join(dir, "origin.git");
    const repo = join(dir, "repo");
    git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
    git(dir, "clone", "--quiet", origin, repo);
    git(repo, "checkout", "--quiet", "-b", "main");
    writeFileSync(join(repo, "README.md"), "base\n");
    git(repo, "add", "README.md");
    git(repo, "commit", "--quiet", "-m", "chore: start");

    const forge = new LocalForge({ cwd: dir, env: ENV, now: () => Date.now(), db: join(dir, "land.db") });
    await assert.rejects(forge.submit({ repo, branch: "job/nope" }), /was not pushed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
