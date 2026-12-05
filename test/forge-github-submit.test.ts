// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * GATE-github-submit: a candidate has at most one open pull request.
 *
 * The adapter runs `gh` and `git` by name, so the test puts a stand-in `gh`
 * first on `PATH`. It records every call and answers `pr list` from a file the
 * test writes, which is what the site would say about open pull requests. A
 * real temporary repository with a bare remote holds the branch, so the push
 * and the delete are real git.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GitHubForge } from "../src/forge-github.ts";

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
// A test's git must answer about the repository it is told to work in, never
// about whatever repository the test runner itself was started from.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete ENV[name];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: ENV }).trim();
}

interface StandIn {
  /** The directory to put first on `PATH`. */
  bin: string;
  /** Every `gh` call, one argument list per line, in order. */
  calls: () => string[][];
  /** The open pull requests `gh pr list` reports, as its JSON body. */
  says: (list: string) => void;
}

/**
 * A stand-in `gh`. It appends its arguments to a log, answers `pr list` with
 * the JSON the test last wrote, and answers `pr create` by adding the branch
 * to the same JSON, the way the site would.
 */
function standInGh(dir: string): StandIn {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "gh.log");
  const list = join(dir, "gh-list.json");
  writeFileSync(log, "");
  writeFileSync(list, "[]");
  const script = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const log = ${JSON.stringify(log)};
const list = ${JSON.stringify(list)};
const args = process.argv.slice(2);
appendFileSync(log, JSON.stringify(args) + "\\n");
if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write(readFileSync(list, "utf8"));
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  const head = args[args.indexOf("--head") + 1];
  const open = JSON.parse(readFileSync(list, "utf8"));
  open.push({ number: 100 + open.length });
  writeFileSync(list, JSON.stringify(open));
  process.stdout.write("https://example.invalid/pull/" + head + "\\n");
  process.exit(0);
}
process.stderr.write("stand-in gh: " + args.join(" ") + "\\n");
process.exit(1);
`;
  writeFileSync(join(bin, "gh"), script);
  chmodSync(join(bin, "gh"), 0o755);
  return {
    bin,
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as string[]),
    says: (body: string) => writeFileSync(list, body),
  };
}

interface Fixture {
  dir: string;
  origin: string;
  repo: string;
  gh: StandIn;
  env: NodeJS.ProcessEnv;
}

/** A bare remote with one branch on it, a clone, and a `job/a` to offer. */
function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-forge-github-"));
    try {
      const origin = join(dir, "origin.git");
      const seed = join(dir, "seed");
      const repo = join(dir, "repo");
      git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
      git(dir, "clone", "--quiet", origin, seed);
      git(seed, "checkout", "--quiet", "-b", "main");
      writeFileSync(join(seed, "README.md"), "base\n");
      git(seed, "add", "-A");
      git(seed, "commit", "--quiet", "-m", "chore: start");
      git(seed, "push", "--quiet", "origin", "main");
      git(dir, "clone", "--quiet", origin, repo);
      git(repo, "checkout", "--quiet", "-b", "job/a");
      writeFileSync(join(repo, "a.txt"), "a\n");
      git(repo, "add", "a.txt");
      git(repo, "commit", "--quiet", "-m", "feat: a");

      const gh = standInGh(dir);
      const env: NodeJS.ProcessEnv = {
        ...ENV,
        PATH: `${gh.bin}:${ENV.PATH ?? ""}`,
      };
      await fn({ dir, origin, repo, gh, env });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "submit pushes the branch and opens one pull request",
  withRepo(async ({ origin, repo, gh, env }) => {
    const forge = new GitHubForge({ env });
    await forge.submit({ repo, branch: "job/a" });

    assert.equal(git(origin, "rev-parse", "refs/heads/job/a").length, 40, "the branch is on the remote");
    const calls = gh.calls().filter((args) => args[0] === "pr");
    const creates = calls.filter((args) => args[1] === "create");
    assert.equal(creates.length, 1, `one pull request is opened: ${JSON.stringify(calls)}`);
    const created = creates[0];
    assert.equal(created[created.indexOf("--head") + 1], "job/a");
    assert.equal(created[created.indexOf("--base") + 1], "main");
  }),
);

test(
  "a second submit opens no second pull request",
  withRepo(async ({ repo, gh, env }) => {
    const forge = new GitHubForge({ env });
    await forge.submit({ repo, branch: "job/a" });
    await forge.submit({ repo, branch: "job/a" });

    const creates = gh.calls().filter((args) => args[0] === "pr" && args[1] === "create");
    assert.equal(creates.length, 1, `one pull request, not two: ${JSON.stringify(gh.calls())}`);
  }),
);

test(
  "remove twice deletes the branch and does not throw the second time",
  withRepo(async ({ origin, repo, env }) => {
    const forge = new GitHubForge({ env });
    await forge.submit({ repo, branch: "job/a" });
    await forge.remove({ repo, branch: "job/a" });
    assert.throws(() => git(origin, "rev-parse", "refs/heads/job/a"), "the branch is gone from the remote");
    await forge.remove({ repo, branch: "job/a" });
    // The second ask is the tick that did not see the first answer: a branch
    // the remote no longer holds counts as removed.
    await forge.remove({ repo, branch: "job/a" });
  }),
);
