// SPDX-License-Identifier: LicenseRef-Proprietary
// 0090: `loom approve` hands loom one approved issue. The file it names is read
// at `--base`'s commit and never from the working tree, so an uncommitted
// `approved:` line approves nothing, and the thread it opens carries the commit
// the verb read the file at. Every case builds a real repository and a real
// store, because both are what the verb reads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { APPROVE_USAGE, approveCommand } from "../src/approve.ts";
import { issueModel } from "../src/tick.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import type { Thread } from "../src/core/index.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);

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
};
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

/** One brief, approved or not, waiting on the ids it names. */
function brief(id: string, blockedBy: readonly string[], approved: string | null): string {
  const front = [`id: ${id}`, `blocked-by: [${blockedBy.join(", ")}]`];
  if (approved !== null) front.push(`approved: ${approved}`);
  return ["---", ...front, "---", `# ${id}`, "", "## Definition of done", "", "it works", ""].join(
    "\n",
  );
}

/** Approved, and waiting on nothing. */
const A = "0002-a-brief";
/** Approved, and waiting on `A`. */
const DEPENDENT = "0004-dependent-brief";
/** Not approved: it is never handed over. */
const B = "0003-b-brief";

interface Fixture {
  /** The clone the verb reads: `--repo=app` resolves to it under `home`. */
  repo: string;
  /** The directory loom runs in: the thread store lives under it. */
  home: string;
  /** The commit `main` holds. */
  main: string;
  write: (path: string, body: string) => void;
  commit: (message?: string) => string;
  run: (args?: readonly string[]) => Promise<{ lines: string[]; errs: string[]; code: number }>;
  threads: () => Thread[];
  threadOf: (issue: string) => Thread | undefined;
}

function withRepo(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-approve-"));
    try {
      const repo = join(dir, "home", "var", "repos", "app");
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "--quiet", "-b", "main");
      mkdirSync(join(repo, "plan", "issues"), { recursive: true });
      writeFileSync(join(repo, "plan", "issues", `${A}.md`), brief(A, [], "2026-12-04"));
      writeFileSync(
        join(repo, "plan", "issues", `${DEPENDENT}.md`),
        brief(DEPENDENT, [A], "2026-12-04"),
      );
      writeFileSync(join(repo, "plan", "issues", `${B}.md`), brief(B, [], null));
      writeFileSync(join(repo, "README.md"), "app\n");
      git(repo, "add", "-A");
      git(repo, "commit", "--quiet", "-m", "chore(plan): issues");

      const home = join(dir, "home");
      const write = (path: string, body: string): void => {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), body);
      };
      const commit = (message = "chore(plan): an issue"): string => {
        git(repo, "add", "-A");
        git(repo, "commit", "--quiet", "-m", message);
        return git(repo, "rev-parse", "HEAD");
      };
      const run: Fixture["run"] = async (args = [`--repo=app`, `--issue=plan/issues/${A}.md`]) => {
        const lines: string[] = [];
        const errs: string[] = [];
        const code = await approveCommand(args, {
          cwd: home,
          env: ENV,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: (line) => errs.push(line),
        });
        return { lines, errs, code };
      };
      const withThreads = <T>(fn: (threads: ThreadStore) => T): T => {
        const threads = ThreadStore.open(join(home, "var", "weaver.db"));
        try {
          return fn(threads);
        } finally {
          threads.close();
        }
      };

      await fn({
        repo,
        home,
        main: git(repo, "rev-parse", "main"),
        write,
        commit,
        run,
        threads: () => withThreads((threads) => threads.all()),
        threadOf: (issue) => withThreads((threads) => threads.get("app", issue)),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "approve opens one thread, in waiting, at the commit it read the file at",
  withRepo(async (f) => {
    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("\n"));
    assert.equal(result.lines.length, 1, "one line");
    const line = result.lines[0] ?? "";
    assert.match(line, /0002-a-brief/, "the line names the issue");
    assert.ok(line.includes(f.main), "the line names the commit");
    assert.match(line, /waiting/, "the line names the state");

    const thread = f.threadOf(A);
    assert.notEqual(thread, undefined, "the thread is in the store");
    assert.equal(thread?.state, "waiting");
    assert.equal(thread?.inputCommit, f.main, "the input commit is the one it read the file at");
    assert.equal(thread?.model, issueModel([ALLOWED], ALLOWED));
  }),
);

test(
  "the input commit is the commit --base names, not the branch's head now",
  withRepo(async (f) => {
    const approvedAt = f.main;
    // A later commit moves `main`; `--base` names the first one.
    f.write("plan/issues/0005-later.md", brief("0005-later", [], "2026-12-04"));
    const moved = f.commit("chore(plan): a later issue");
    assert.notEqual(moved, approvedAt);

    const result = await f.run(["--repo=app", `--issue=plan/issues/${A}.md`, `--base=${approvedAt}`]);
    assert.equal(result.code, 0, result.errs.join("\n"));
    assert.equal(f.threadOf(A)?.inputCommit, approvedAt);
  }),
);

test(
  "an uncommitted approved: line approves nothing",
  withRepo(async (f) => {
    // `B` has no approval at `main`; the working tree gives it one.
    f.write(`plan/issues/${B}.md`, brief(B, [], "2026-12-04"));

    const result = await f.run(["--repo=app", `--issue=plan/issues/${B}.md`]);
    assert.equal(result.code, 1, "an uncommitted approval is refused");
    assert.match(result.errs.join("\n"), /approved/);
    assert.deepEqual(f.threads(), [], "a refused call writes no row");
  }),
);

test(
  "a refused call writes no row: a file absent at the commit",
  withRepo(async (f) => {
    const result = await f.run(["--repo=app", "--issue=plan/issues/0099-absent.md"]);
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /0099-absent\.md/);
    assert.deepEqual(f.threads(), []);
  }),
);

test(
  "a refused call writes no row: no approved: date at the commit",
  withRepo(async (f) => {
    const result = await f.run(["--repo=app", `--issue=plan/issues/${B}.md`]);
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /approved/);
    assert.deepEqual(f.threads(), []);
  }),
);

test(
  "a refused call writes no row: a thread already exists",
  withRepo(async (f) => {
    const first = await f.run();
    assert.equal(first.code, 0, first.errs.join("\n"));
    const before = f.threads();

    const again = await f.run();
    assert.equal(again.code, 1);
    assert.match(again.errs.join("\n"), /already exists/);
    assert.deepEqual(f.threads(), before, "the second call changed no row");
  }),
);

test(
  "a refused call writes no row: a blocked-by id has no thread, and the line names it",
  withRepo(async (f) => {
    const result = await f.run(["--repo=app", `--issue=plan/issues/${DEPENDENT}.md`]);
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), new RegExp(A), "the line names the id it waits on");
    assert.deepEqual(f.threads(), [], "the dependent thread is not opened");
  }),
);

test(
  "an issue whose blocked-by id has a thread is opened",
  withRepo(async (f) => {
    const first = await f.run();
    assert.equal(first.code, 0, first.errs.join("\n"));

    const second = await f.run(["--repo=app", `--issue=plan/issues/${DEPENDENT}.md`]);
    assert.equal(second.code, 0, second.errs.join("\n"));
    assert.equal(f.threadOf(DEPENDENT)?.state, "waiting");
  }),
);

test(
  "misuse is a usage error and writes no row",
  withRepo(async (f) => {
    const result = await f.run(["--repo=app"]);
    assert.equal(result.code, 2);
    assert.deepEqual(result.errs, [APPROVE_USAGE]);
    assert.deepEqual(f.threads(), []);
  }),
);
