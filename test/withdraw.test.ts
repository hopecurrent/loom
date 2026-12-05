// SPDX-License-Identifier: LicenseRef-Proprietary
// 0092: `loom withdraw` takes an approval back before it lands
// (`JOB-withdraw`). The verb parks one thread, with the owner's reason,
// through the store's own `park` transition; it refuses a thread loom does not
// hold, one that landed, and one a run is working on; and the tick's `decide`
// gives no action for the thread it parked.
//
// Every case builds a real repository and a real store, because the verb
// resolves `--repo=NAME` against the desk and writes to the thread record.
// Removal of the `approved:` line on `main` is part of the fixture that proves
// the park, and not the withdrawal: once the tick reads the store (0091),
// removing the line stops nothing on its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WITHDRAW_USAGE, withdrawCommand } from "../src/approve.ts";
import { FrontMatterApproved } from "../src/approved.ts";
import { decide } from "../src/core/index.ts";
import type { Thread } from "../src/core/index.ts";
import { ThreadDb as ThreadStore } from "../src/thread.ts";
import { DEFAULT_THREAD_BUDGET_ATTEMPTS, DEFAULT_THREAD_BUDGET_MICRO_USD } from "../src/tick.ts";
import type { Action } from "../src/core/index.ts";

const ALLOWED = "deepseek/deepseek-v4.1-flash-1017";
const MODEL = "deepseek/deepseek-v4.1-flash-1017";
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const REASON = "the owner read the brief again";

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

/** One brief, approved, waiting on nothing. */
const ISSUE = "0002-a-brief";

function brief(id: string, approved: string | null): string {
  const front = [`id: ${id}`, "blocked-by: []"];
  if (approved !== null) front.push(`approved: ${approved}`);
  return ["---", ...front, "---", `# ${id}`, "", "## Definition of done", "", "it works", ""].join(
    "\n",
  );
}

interface Fixture {
  /** The clone the verb resolves `--repo=app` to, under `home`. */
  repo: string;
  /** The directory loom runs in: the thread record lives under it. */
  home: string;
  /** A thread, as the store holds it now. */
  threadOf: () => Thread | undefined;
  /** Every thread the store holds. */
  threads: () => Thread[];
  /** Every event of the issue's thread, in order. */
  events: () => Array<{ transition: string; toState: string }>;
  /** Put the issue's thread into `state`, the way the loop would. */
  put: (state: Thread["state"]) => void;
  /** Remove the issue's `approved:` line on `main` and commit it. */
  unapprove: () => void;
  /** What the tick's approved list holds for this target, now. */
  approved: () => string[];
  /** What `decide` returns for a view of this target's threads and store. */
  actions: () => Action[];
  /** The approved view entry for the issue, as the tick builds it. */
  viewOf: () => { id: string; target: string; task: string; blockedBy: string[]; priority: number; commit: string; model: string }[];
  run: (args?: readonly string[]) => Promise<{ lines: string[]; errs: string[]; code: number }>;
}

function withStore(fn: (f: Fixture) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-withdraw-"));
    try {
      const repo = join(dir, "home", "var", "repos", "app");
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "--quiet", "-b", "main");
      mkdirSync(join(repo, "plan", "issues"), { recursive: true });
      writeFileSync(join(repo, "plan", "issues", `${ISSUE}.md`), brief(ISSUE, "2026-12-04"));
      writeFileSync(join(repo, "README.md"), "app\n");
      git(repo, "add", "-A");
      git(repo, "commit", "--quiet", "-m", "chore(plan): issues");
      const main = git(repo, "rev-parse", "main");

      const home = join(dir, "home");
      const path = join(home, "var", "weaver.db");
      const withThreads = <T>(body: (threads: ThreadStore) => T): T => {
        const threads = ThreadStore.open(path);
        try {
          return body(threads);
        } finally {
          threads.close();
        }
      };

      // The thread `loom approve` opens: waiting, at `main`'s commit.
      const opened = withThreads((threads) =>
        threads.create({
          target: "app",
          issue: ISSUE,
          inputCommit: main,
          model: MODEL,
          budgetMicroUsd: DEFAULT_THREAD_BUDGET_MICRO_USD,
          budgetAttempts: DEFAULT_THREAD_BUDGET_ATTEMPTS,
          createdAt: NOW,
        }),
      );
      assert.ok(opened.ok, "the fixture's thread is opened");

      const put = (state: Thread["state"]): void => {
        withThreads((threads) => {
          if (state !== "waiting") assert.ok(threads.makeReady("app", ISSUE, NOW).ok);
          if (state === "running") assert.ok(threads.start("app", ISSUE, NOW, "job-1").ok);
          if (state === "candidate") {
            assert.ok(threads.start("app", ISSUE, NOW, "job-1").ok);
            assert.ok(
              threads.succeed("app", ISSUE, NOW, { branch: "job/1", head: "a".repeat(40) }).ok,
            );
          }
          if (state === "parked") assert.ok(threads.park("app", ISSUE, NOW, "someone parked it").ok);
          if (state === "landed") {
            assert.ok(threads.start("app", ISSUE, NOW, "job-1").ok);
            assert.ok(
              threads.succeed("app", ISSUE, NOW, { branch: "job/1", head: "a".repeat(40) }).ok,
            );
            assert.ok(threads.land("app", ISSUE, NOW, "b".repeat(40)).ok);
          }
        });
      };

      const unapprove = (): void => {
        writeFileSync(join(repo, "plan", "issues", `${ISSUE}.md`), brief(ISSUE, null));
        git(repo, "add", "-A");
        git(repo, "commit", "--quiet", "-m", "chore(plan): withdrawn");
      };

      const threadOf = (): Thread | undefined => withThreads((threads) => threads.get("app", ISSUE));

      const approved = (): string[] =>
        withThreads((threads) =>
          new FrontMatterApproved()
            .read(repo)
            .issues.filter((issue) => issue.id === ISSUE)
            .map((issue) => issue.id)
            .filter(() => threads.get("app", ISSUE)?.state !== "parked"),
        );

      const viewOf: Fixture["viewOf"] = () =>
        approved().map((id) => ({
          id,
          target: "app",
          task: `plan/issues/${ISSUE}.md`,
          blockedBy: [],
          priority: 0,
          commit: main,
          model: MODEL,
        }));

      const actions = (): Action[] =>
        decide(
          {
            approved: viewOf(),
            threads: withThreads((threads) => threads.all("app")),
            jobs: [],
            leases: [],
            main,
            spentTodayMicroUsd: 0,
            dayCapMicroUsd: 25_000_000,
            models: [ALLOWED],
          },
          NOW,
        );

      const run: Fixture["run"] = async (args = [`--repo=app`, `--issue=${ISSUE}`, `--reason=${REASON}`]) => {
        const lines: string[] = [];
        const errs: string[] = [];
        const code = await withdrawCommand(args, {
          cwd: home,
          now: () => NOW,
          out: (line) => lines.push(line),
          err: (line) => errs.push(line),
        });
        return { lines, errs, code };
      };

      await fn({
        repo,
        home,
        threadOf,
        threads: () => withThreads((threads) => threads.all()),
        events: () => withThreads((threads) => threads.events("app", ISSUE)),
        put,
        unapprove,
        approved,
        actions,
        viewOf,
        run,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "a withdrawal of a ready thread parks it, with the reason, and the tick gives no action for it",
  withStore(async (f) => {
    // Before the withdrawal the thread is in the loop, so the test knows the
    // empty answer afterwards is the withdrawal's doing: a `ready` thread whose
    // blockers have landed is what the tick enqueues.
    f.put("ready");
    assert.deepEqual(f.approved(), [ISSUE], "the thread is approved before the withdrawal");
    assert.ok(
      f.actions().some((action) => action.kind !== "reap" && action.issue === ISSUE),
      "the tick has something to do with the thread before the withdrawal",
    );
    const before = f.events().length;

    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("\n"));
    assert.equal(result.lines.length, 1, "one line");
    assert.match(result.lines[0] ?? "", /0002-a-brief/);
    assert.match(result.lines[0] ?? "", /parked/);

    const thread = f.threadOf();
    assert.equal(thread?.state, "parked");
    assert.ok(thread?.reason?.includes(REASON), "the thread carries the owner's reason");

    const events = f.events();
    assert.equal(events.length, before + 1, "one event for the transition");
    assert.equal(events.at(-1)?.transition, "park");
    assert.equal(events.at(-1)?.toState, "parked");

    assert.deepEqual(f.approved(), [], "the parked thread is out of the tick's list");
    assert.deepEqual(
      f.actions().filter((action) => action.kind === "open-thread"),
      [],
      "the tick opens no thread for the withdrawn issue",
    );
    assert.deepEqual(f.actions(), [], "decide gives no action for the withdrawn thread");
  }),
);

test(
  "a withdrawal of a candidate thread parks it, with the reason, and the tick gives no action for it",
  withStore(async (f) => {
    f.put("candidate");
    assert.ok(
      f.actions().some((action) => action.kind !== "reap" && action.issue === ISSUE),
      "the tick has something to do with the candidate before the withdrawal",
    );

    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("\n"));
    assert.equal(f.threadOf()?.state, "parked");
    assert.deepEqual(f.actions(), [], "decide gives no action for the withdrawn thread");
  }),
);

test(
  "the withdrawal stops the thread even after the approved: line is gone from main",
  withStore(async (f) => {
    // Removing the line no longer stops anything on its own (0091): the tick
    // reads the store. The park is what stops it.
    f.unapprove();
    assert.deepEqual(f.approved(), [], "the file is no longer approved");

    const result = await f.run();
    assert.equal(result.code, 0, result.errs.join("\n"));
    assert.equal(f.threadOf()?.state, "parked");
    assert.deepEqual(f.actions(), []);
  }),
);

test(
  "a refusal: no thread exists, and the store is left as it was",
  withStore(async (f) => {
    const result = await f.run(["--repo=app", "--issue=0099-absent", `--reason=${REASON}`]);
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /no thread for 0099-absent/);
    assert.equal(f.threadOf()?.state, "waiting", "the other thread did not move");
    assert.equal(f.events().filter((event) => event.transition === "park").length, 0);
  }),
);

test(
  "a refusal: the thread landed, and the store is left as it was",
  withStore(async (f) => {
    f.put("landed");
    const before = f.threads();

    const result = await f.run();
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /landed/);
    assert.deepEqual(f.threads(), before, "a refused call changes no row");
  }),
);

test(
  "a refusal: the thread is running, and the line says to cancel the job first",
  withStore(async (f) => {
    f.put("running");
    const before = f.threads();

    const result = await f.run();
    assert.equal(result.code, 1);
    assert.match(result.errs.join("\n"), /running/);
    assert.match(result.errs.join("\n"), /cancel/);
    assert.deepEqual(f.threads(), before, "a refused call changes no row");
  }),
);

test(
  "misuse is a usage error and changes no row",
  withStore(async (f) => {
    const before = f.threads();
    for (const args of [
      ["--repo=app", `--issue=${ISSUE}`],
      ["--repo=app", `--reason=${REASON}`],
      ["--reason=${REASON}", `--issue=${ISSUE}`],
      ["--repo=app", `--issue=${ISSUE}`, "--reason="],
    ]) {
      const result = await f.run(args);
      assert.equal(result.code, 2, args.join(" "));
      assert.deepEqual(result.errs, [WITHDRAW_USAGE], args.join(" "));
    }
    assert.deepEqual(f.threads(), before);
  }),
);
