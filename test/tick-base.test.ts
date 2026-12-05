// SPDX-License-Identifier: LicenseRef-Proprietary
// 0099: `JOB-base-current`. A pass, and `loom approve`, read the base branch as
// the remote has it, not as the clone last left it. Each case builds a temporary
// remote and a temporary clone of it, and the clone keeps git's own fetch
// setting: nothing below writes `remote.origin.fetch`, because the rule is that
// the fetch names the base branch and a clone's setting makes no difference.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { approveCommand } from "../src/approve.ts";
import { DEFAULT_THREADS_DB, tickCommand } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  LOOM_MODEL: ALLOWED,
  LOOM_MODELS_ALLOWED: ALLOWED,
  LOOM_DAY_CAP_USD: "25.00",
};
// The pointers a hook leaves in the environment would send every command below
// to the tree the hook is committing, as `test/approved.test.ts` says.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete ENV[name];

function git(cwd: string, ...args: string[]): string {
  const ran = spawnSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", env: ENV },
  );
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

/** The commit `ref` names in `repo`, or `undefined` when it names none. */
function commitOrNone(repo: string, ref: string): string | undefined {
  const ran = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    cwd: repo,
    encoding: "utf8",
    env: ENV,
  });
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

/** One brief, approved or not, waiting on the ids it names. */
function brief(id: string, approved: string | null): string {
  const front = [`id: ${id}`, "blocked-by: []"];
  if (approved !== null) front.push(`approved: ${approved}`);
  return ["---", ...front, "---", `# ${id}`, "", "## Definition of done", "", "it works", ""].join(
    "\n",
  );
}

interface Fixture {
  /** The remote the clone fetches from. */
  origin: string;
  /** The clone loom reads: `--repo=app` resolves to it under `home`. */
  clone: string;
  /** A second clone, where a commit is made and pushed, standing in for elsewhere. */
  other: string;
  /** The directory loom runs in: the stores live under it. */
  home: string;
  /** The commit the clone's `main` holds. */
  main: () => string;
  /** Push `main` from `where` to the remote; commit first when `message` is given. */
  push: (where: string, message?: string) => string;
  /** One pass over the clone. */
  run: () => Promise<{ lines: string[]; errs: string[]; code: number }>;
  /** `loom approve`, as the command line runs it. */
  approve: (issue: string) => Promise<{ lines: string[]; errs: string[]; code: number }>;
  /** The threads the store holds. */
  threads: () => { issue: string; inputCommit: string; state: string }[];
}

/** A remote, a seed, and two clones of it, all in one temporary directory. */
function withRemote(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-tick-base-"));
    try {
      const origin = join(dir, "origin.git");
      git(dir, "init", "--quiet", "--bare", "-b", "main", origin);

      const seed = join(dir, "seed");
      git(dir, "clone", "--quiet", origin, seed);
      mkdirSync(join(seed, "plan", "issues"), { recursive: true });
      writeFileSync(join(seed, "plan", "issues", "0002-a-brief.md"), brief("0002-a-brief", null));
      writeFileSync(join(seed, "README.md"), "app\n");
      git(seed, "add", "-A");
      git(seed, "commit", "--quiet", "-m", "chore: seed");
      git(seed, "push", "--quiet", "origin", "main");

      // The clone loom reads, where a deployment keeps them, so `--repo=app`
      // resolves the way a deployment's does. Its fetch setting is the one
      // `git clone` writes, untouched by this file.
      const home = join(dir, "home");
      const clone = join(home, "var", "repos", "app");
      mkdirSync(dirname(clone), { recursive: true });
      git(dir, "clone", "--quiet", origin, clone);

      // Somewhere else: a second clone, where the owner commits and pushes.
      const other = join(dir, "other");
      git(dir, "clone", "--quiet", origin, other);

      const main = (): string => git(clone, "rev-parse", "main");
      const push = (where: string, message?: string): string => {
        if (message !== undefined) {
          git(where, "add", "-A");
          git(where, "commit", "--quiet", "-m", message);
        }
        git(where, "push", "--quiet", "origin", "main");
        return git(where, "rev-parse", "HEAD");
      };

      const run: Fixture["run"] = async () => {
        const lines: string[] = [];
        const errs: string[] = [];
        const code = await tickCommand(["--repo=app"], {
          cwd: home,
          env: ENV,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: (line) => errs.push(line),
        });
        return { lines, errs, code };
      };
      const approve: Fixture["approve"] = async (issue) => {
        const lines: string[] = [];
        const errs: string[] = [];
        const code = await approveCommand([`--repo=app`, `--issue=${issue}`], {
          cwd: home,
          env: ENV,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: (line) => errs.push(line),
        });
        return { lines, errs, code };
      };
      const threads: Fixture["threads"] = () => {
        const store = ThreadStore.open(join(home, DEFAULT_THREADS_DB));
        try {
          return store.all().map((thread) => ({
            issue: thread.issue,
            inputCommit: thread.inputCommit,
            state: thread.state,
          }));
        } finally {
          store.close();
        }
      };

      await fn({ origin, clone, other, home, main, push, run, approve, threads });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "after a new commit reaches the remote's main, one pass leaves the clone's main there",
  withRemote(async (f) => {
    const before = f.main();
    // Somewhere else: a commit on the remote's main that the clone has not seen.
    writeFileSync(join(f.other, "README.md"), "a commit made elsewhere\n");
    const pushed = f.push(f.other, "chore: a commit made elsewhere");
    assert.equal(f.main(), before, "the clone has not seen the remote's commit yet");

    const { code, errs } = await f.run();
    assert.equal(code, 0, `the pass refused: ${errs.join("\n")}`);
    assert.equal(f.main(), pushed, "the pass read the remote's main, not the clone's");
  }),
);

test(
  "a job branch that exists only in the clone is still there after the pass",
  withRemote(async (f) => {
    git(f.clone, "branch", "job/x", f.main());
    assert.equal(commitOrNone(f.clone, "refs/heads/job/x"), f.main());

    const { code, errs } = await f.run();
    assert.equal(code, 0, `the pass refused: ${errs.join("\n")}`);
    assert.equal(
      commitOrNone(f.clone, "refs/heads/job/x"),
      f.main(),
      "a branch the remote does not have is not the pass's to take away",
    );
  }),
);

test(
  "loom approve accepts an issue that only the remote's new main holds",
  withRemote(async (f) => {
    const issue = "plan/issues/0002-a-brief.md";
    // Nowhere yet: the clone's main holds the brief without an approval.
    const refused = await f.approve(issue);
    assert.equal(refused.code, 1);
    assert.deepEqual(f.threads(), []);

    // The owner approves it elsewhere and pushes.
    writeFileSync(join(f.other, issue), brief("0002-a-brief", "2026-12-05"));
    const pushed = f.push(f.other, "docs(plan): approve the brief");
    assert.notEqual(f.main(), pushed, "the clone has not seen the approval yet");

    const accepted = await f.approve(issue);
    assert.equal(accepted.code, 0, `the approval refused: ${accepted.errs.join("\n")}`);
    assert.deepEqual(
      f.threads().map((thread) => ({ issue: thread.issue, inputCommit: thread.inputCommit })),
      [{ issue: "0002-a-brief", inputCommit: pushed }],
      "the thread is opened at the commit the approval is read from",
    );
  }),
);

test(
  "when the clone's main holds a commit the remote lacks, the pass exits 1 and names both",
  withRemote(async (f) => {
    const before = f.main();
    writeFileSync(join(f.clone, "README.md"), "a commit made on the box\n");
    git(f.clone, "add", "-A");
    git(f.clone, "commit", "--quiet", "-m", "chore: a commit the remote lacks");
    const local = f.main();
    assert.notEqual(local, before);

    const { code, errs } = await f.run();
    assert.equal(code, 1, "a clone ahead of the remote stops the pass");
    const said = errs.join("\n");
    assert.ok(said.includes(local), `the line names the clone's commit: ${said}`);
    assert.ok(said.includes(before), `the line names the remote's commit: ${said}`);
    assert.equal(f.main(), local, "the pass changed no branch");
  }),
);
