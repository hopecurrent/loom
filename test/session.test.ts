// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Job, Lease } from "../src/core/index.ts";
import { LocalForge } from "../src/forge.ts";
import type { Candidate, Forge, LandOutcome } from "../src/forge.ts";
import { LandDb } from "../src/land.ts";
import { Ledger } from "../src/ledger.ts";
import type { RunOptions, RunOutcome } from "../src/runner.ts";
import {
  Semaphore,
  SessionDb,
  SessionError,
  classify,
  closeSession,
  eta,
  formatDuration,
  formatUsd,
  parseDuration,
  sentence,
  sessionCommand,
  showSession,
  startSession,
} from "../src/session.ts";
import type { SessionDeps } from "../src/session.ts";
import { Store } from "../src/store.ts";

/**
 * The questions: do no more than N runs happen at once, is the sentence a
 * function of state, does a session close once, and does a session with a
 * missing issue refuse to start before it writes anything.
 */

const START = Date.UTC(2026, 10, 29, 10, 0, 0);

/** A forge whose submit does nothing and whose land the test supplies. */
function forgeOf(land: (candidate: Candidate) => Promise<LandOutcome>): Forge {
  return { submit: async () => undefined, land };
}

const BRIEF = `# Task: a fake issue

## Seam

the seam

## What to build

something

## Definition of done

- [ ] it works

## Verification

\`./checks\`

## Non-goals

- nothing else

## Surface delta

none

## Size

S
`;

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-session-"));
  try {
    mkdirSync(join(dir, "plan/issues"), { recursive: true });
    mkdirSync(join(dir, "repo"));
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function issues(dir: string, ...names: string[]): void {
  for (const name of names) writeFileSync(join(dir, "plan/issues", `${name}.md`), BRIEF);
}

function script(dir: string, name: string, body: string): string {
  const path = join(dir, `${name}.sh`);
  writeFileSync(path, `#!/bin/sh\nset -eu\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

type Run = NonNullable<SessionDeps["run"]>;

function outcome(job: Job, result: "succeeded" | "failed", extra: Partial<RunOutcome> = {}): RunOutcome {
  return {
    jobId: job.id,
    outcome: result,
    exitCode: result === "succeeded" ? 0 : 1,
    signal: null,
    timedOut: false,
    elapsedMs: 1000,
    worktree: "-",
    branch: `job/${job.id}`,
    logPath: "-",
    ledgerRunId: null,
    ledgerError: null,
    reason: null,
    finished: true,
    error: null,
    startedAt: 0,
    endedAt: 0,
    ...extra,
  };
}

/** A runner that takes `ms` of fake time, reports through the store, and says what `decide` says. */
function fakeRun(
  clock: { at: number },
  ms: number,
  decide: (job: Job) => { result: "succeeded" | "failed"; exitCode?: number },
  seen: { job: Job; options: RunOptions }[] = [],
): Run {
  return async (job: Job, lease: Lease, options: RunOptions) => {
    seen.push({ job, options });
    const startedAt = clock.at;
    clock.at += ms;
    const { result, exitCode } = decide(job);
    await options.jobs?.finish(job.id, lease.fence, result, clock.at);
    return outcome(job, result, {
      exitCode: exitCode ?? (result === "succeeded" ? 0 : 1),
      elapsedMs: ms,
      startedAt,
      endedAt: clock.at,
    });
  };
}

test("the semaphore never holds more than its limit, and says so", async () => {
  const semaphore = new Semaphore(2);
  let running = 0;
  let most = 0;
  await Promise.all(
    Array.from({ length: 7 }, async () => {
      await semaphore.acquire();
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((done) => setImmediate(done));
      running -= 1;
      semaphore.release();
    }),
  );
  assert.equal(most, 2);
  assert.equal(semaphore.peak, 2);
  assert.equal(semaphore.inFlight, 0);
  assert.throws(() => semaphore.release(), SessionError);
  assert.throws(() => new Semaphore(0), /at least 1/);
  assert.throws(() => new Semaphore(1.5), /at least 1/);
});

test("eta, durations and money are plain arithmetic", () => {
  assert.equal(eta(0, 3, null), 0);
  assert.equal(eta(4, 2, null), null);
  assert.equal(eta(5, 2, 1000), 3000);
  assert.equal(parseDuration("4h"), 4 * 3_600_000);
  assert.equal(parseDuration("90s"), 90_000);
  assert.throws(() => parseDuration("4"), /unit/);
  assert.throws(() => parseDuration("0s"), /at least/);
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(65_000), "1m 5s");
  assert.equal(formatDuration(3_660_000), "1h 1m");
  assert.equal(formatUsd(0), "$0.0000");
  assert.equal(formatUsd(1_234_567), "$1.2346");
});

test("three fake issues produce the expected sentence, the file, and the notice", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a", "b", "c");
    const notify = script(dir, "notify", `printf '%s\\n' "$1" >> notified.txt`);
    const clock = { at: START };
    const lines: string[] = [];
    const closed = await startSession(
      { issues: ["a", "b", "c"], concurrency: 1, repo: join(dir, "repo"), id: "s1" },
      {
        cwd: dir,
        env: { PATH: process.env.PATH, NOTIFY_CMD: notify },
        now: () => clock.at,
        out: (line) => lines.push(line),
        run: fakeRun(clock, 1000, (job) =>
          job.id === "s1-b" ? { result: "failed", exitCode: 3 } : { result: "succeeded" },
        ),
        forge: forgeOf(async (candidate) =>
          candidate.branch === "job/s1-a"
            ? { landed: true }
            : { landed: false, reason: "checks-failed" },
        ),
      },
    );

    const expected =
      "Session s1 closed after 3s: 3 issues, 1 landed (a); 1 failed (b: exit 3); " +
      "1 needs a decision (c: not landed: checks-failed). Cost $0.0000.";
    assert.equal(closed.sentence, expected);
    assert.equal(closed.closed, true);
    assert.equal(closed.clean, false);
    assert.equal(readFileSync(join(dir, "var/sessions/s1.md"), "utf8"), `${expected}\n`);
    assert.equal(readFileSync(join(dir, "notified.txt"), "utf8"), `${expected}\n`);
    assert.equal(await showSession("s1", { cwd: dir }), expected);
  });
});

test("three clean runs land one at a time, and the sentence counts them", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a", "b", "c");
    const clock = { at: START };
    let running = 0;
    let peak = 0;
    const order: string[] = [];
    const closed = await startSession(
      { issues: ["a", "b", "c"], concurrency: 3, repo: join(dir, "repo"), id: "s1" },
      {
        cwd: dir,
        env: { PATH: process.env.PATH },
        now: () => clock.at,
        run: fakeRun(clock, 1000, () => ({ result: "succeeded" })),
        forge: forgeOf(async (candidate) => {
          running += 1;
          peak = Math.max(peak, running);
          order.push(candidate.branch);
          await new Promise<void>((done) => setImmediate(done));
          running -= 1;
          return { landed: true };
        }),
      },
    );

    assert.equal(peak, 1, "one land at a time");
    assert.deepEqual(order.sort(), ["job/s1-a", "job/s1-b", "job/s1-c"]);
    assert.equal(
      closed.sentence,
      "Session s1 closed after 3s: 3 issues, 3 landed (a, b, c). Cost $0.0000.",
    );
    assert.equal(closed.clean, true);
    assert.equal(await showSession("s1", { cwd: dir }), closed.sentence);
  });
});

test("a refused land records its reason and the check that failed", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a");
    const clock = { at: START };
    const closed = await startSession(
      { issues: ["a"], concurrency: 1, repo: join(dir, "repo"), id: "s1" },
      {
        cwd: dir,
        env: { PATH: process.env.PATH },
        now: () => clock.at,
        run: fakeRun(clock, 1000, () => ({ result: "succeeded" })),
        forge: forgeOf(async () => ({
          landed: false,
          reason: "checks-failed",
          result: {
            landed: false,
            branch: "job/s1-a",
            reason: "checks-failed",
            detail: "the check failed",
            failedCheck: "./checks",
          },
        })),
      },
    );

    assert.equal(
      closed.sentence,
      "Session s1 closed after 1s: 1 issue, 1 needs a decision " +
        "(a: not landed: checks-failed: ./checks). Cost $0.0000.",
    );
    const db = SessionDb.open(join(dir, "var/session.db"));
    try {
      const [record] = db.issues("s1");
      assert.equal(record?.outcome, "decision");
      assert.equal(record?.detail, "not landed: checks-failed: ./checks");
    } finally {
      db.close();
    }
  });
});

test("a session closes exactly once, however many ask", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a");
    const notify = script(dir, "notify", `printf '%s\\n' "$1" >> notified.txt`);
    const clock = { at: START };
    const env = { PATH: process.env.PATH, NOTIFY_CMD: notify };
    await startSession(
      { issues: ["a"], concurrency: 1, repo: join(dir, "repo"), id: "s1" },
      {
        cwd: dir,
        env,
        now: () => clock.at,
        run: fakeRun(clock, 1000, () => ({ result: "succeeded" })),
        forge: forgeOf(async () => ({ landed: true })),
      },
    );

    const dbs = [0, 1, 2].map(() => SessionDb.open(join(dir, "var/session.db")));
    const store = Store.open(join(dir, "var/loom.db"));
    const ledger = Ledger.open(join(dir, "var/loom.db"));
    try {
      const again = await Promise.all(
        dbs.map((db) =>
          closeSession("s1", { db, jobs: store, ledger, cwd: dir, env, now: clock.at + 9999 }),
        ),
      );
      assert.deepEqual(again.map((c) => c.closed), [false, false, false]);
    } finally {
      for (const db of dbs) db.close();
      store.close();
      ledger.close();
    }
    const written = readFileSync(join(dir, "var/sessions/s1.md"), "utf8");
    assert.equal(written.trim().split("\n").length, 1, "one sentence in the file");
    assert.equal(readFileSync(join(dir, "notified.txt"), "utf8").trim().split("\n").length, 1);
  });
});

test("two racing closers on an open session: one wins", async () => {
  await withTemp(async (dir) => {
    const first = SessionDb.open(join(dir, "var/session.db"));
    const second = SessionDb.open(join(dir, "var/session.db"));
    try {
      first.create(
        { id: "s1", repo: "r", base: "main", concurrency: 1, startedAt: START, deadlineAt: null },
        [{ issue: "a", jobId: "s1-a", path: "p" }],
      );
      assert.equal(first.closeOnce("s1", START + 1, "one"), true);
      assert.equal(second.closeOnce("s1", START + 2, "two"), false);
      assert.equal(second.get("s1")?.sentence, "one");
      assert.throws(
        () => second.create(
          { id: "s1", repo: "r", base: "main", concurrency: 1, startedAt: START, deadlineAt: null },
          [],
        ),
        /already exists/,
      );
    } finally {
      first.close();
      second.close();
    }
  });
});

test("no more than N runs at once, and the per-repo cap does not hide a granted slot", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a", "b", "c", "d", "e", "f");
    for (const [concurrency, expectedPeak] of [[2, 2], [5, 5]] as const) {
      let running = 0;
      let most = 0;
      const clock = { at: START };
      const run: Run = async (job, lease, options) => {
        running += 1;
        most = Math.max(most, running);
        for (let i = 0; i < 5; i += 1) await new Promise<void>((done) => setImmediate(done));
        running -= 1;
        await options.jobs?.finish(job.id, lease.fence, "succeeded", clock.at);
        return outcome(job, "succeeded");
      };
      const closed = await startSession(
        {
          issues: ["a", "b", "c", "d", "e", "f"],
          concurrency,
          repo: join(dir, "repo"),
          id: `c${concurrency}`,
        },
        { cwd: dir, env: { PATH: process.env.PATH }, now: () => clock.at, run },
      );
      assert.equal(most, expectedPeak, `concurrency ${concurrency}`);
      assert.match(closed.sentence, /6 issues, 6 need a decision/);
    }
  });
});

test("a session with a missing issue refuses to start, and writes nothing", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a");
    writeFileSync(join(dir, "plan/issues/bad.md"), "# Task\n\n## Definition of done\n\nit works\n");
    let ran = 0;
    const deps: SessionDeps = {
      cwd: dir,
      env: { PATH: process.env.PATH },
      now: () => START,
      run: () => {
        ran += 1;
        return Promise.reject(new Error("must not run"));
      },
    };
    await assert.rejects(
      startSession({ issues: ["a", "nope"], concurrency: 2, repo: join(dir, "repo") }, deps),
      /nope: no task file/,
    );
    await assert.rejects(
      startSession({ issues: ["a", "bad"], concurrency: 2, repo: join(dir, "repo") }, deps),
      /bad: missing Verification/,
    );
    await assert.rejects(
      startSession({ issues: ["a", "a"], concurrency: 2, repo: join(dir, "repo") }, deps),
      /listed twice/,
    );
    await assert.rejects(
      startSession({ issues: ["a"], concurrency: 2, repo: join(dir, "no-such-repo") }, deps),
      /not a directory/,
    );
    await assert.rejects(startSession({ issues: ["a"], concurrency: 0, repo: dir }, deps), /at least 1/);
    assert.equal(ran, 0);
    assert.equal(existsSync(join(dir, "var")), false, "no record, no job, no file");
  });
});

test("the command line takes `--flag value`, and refuses a missing issue with exit 2", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a");
    const err: string[] = [];
    const deps: SessionDeps = { cwd: dir, now: () => START, out: () => undefined, err: (l) => err.push(l) };
    const code = await sessionCommand(
      ["start", "--issues", "a,missing", "--concurrency", "5", "--deadline", "4h"],
      deps,
    );
    assert.equal(code, 2);
    assert.match(err.join("\n"), /refusing to start[\s\S]*missing/);
    assert.equal(await sessionCommand(["start", "--issues", "a", "--deadline", "soon"], deps), 2);
    assert.equal(await sessionCommand(["start", "--issues"], deps), 2);
    assert.equal(await sessionCommand(["show", "nope"], deps), 2);
    assert.equal(await sessionCommand(["start", "--bogus=1"], deps), 2);
    assert.equal(existsSync(join(dir, "var")), false);
  });
});

test("the deadline stops new work, caps a run's time, and names what never started", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a", "b", "c");
    const clock = { at: START };
    const seen: { job: Job; options: RunOptions }[] = [];
    const closed = await startSession(
      { issues: ["a", "b", "c"], concurrency: 1, deadlineMs: 2000, repo: join(dir, "repo"), id: "s1" },
      {
        cwd: dir,
        env: { PATH: process.env.PATH },
        now: () => clock.at,
        run: fakeRun(clock, 1500, () => ({ result: "succeeded" }), seen),
        forge: forgeOf(async () => ({ landed: true })),
      },
    );
    assert.deepEqual(seen.map((s) => s.job.id), ["s1-a", "s1-b"]);
    assert.deepEqual(seen.map((s) => s.options.timeoutMs), [2000, 500]);
    assert.equal(
      closed.sentence,
      "Session s1 closed after 3s: 3 issues, 2 landed (a, b); 1 needs a decision (c: never started). Cost $0.0000.",
    );
  });
});

test("show reads an open session from state: what is left and the ETA", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a", "b", "c");
    const clock = { at: START };
    let midway = "";
    const inner = fakeRun(clock, 1000, () => ({ result: "succeeded" }));
    await startSession(
      { issues: ["a", "b", "c"], concurrency: 1, deadlineMs: 3_600_000, repo: join(dir, "repo"), id: "s1" },
      {
        cwd: dir,
        env: { PATH: process.env.PATH },
        now: () => clock.at,
        run: async (job, lease, options) => {
          if (job.id === "s1-b") midway = await showSession("s1", { cwd: dir, now: () => clock.at });
          return inner(job, lease, options);
        },
        forge: forgeOf(async () => ({ landed: true })),
      },
    );
    assert.equal(
      midway,
      "Session s1 is open after 1s: 3 issues, 1 landed (a); 2 still to finish (b: running; c: queued). " +
        "ETA 2s, deadline in 59m 59s. Cost $0.0000.",
    );
  });
});

test("classify: the store speaks only where the session recorded nothing", () => {
  const record = { issue: "a", jobId: "j", path: "p", outcome: null, detail: null, startedAt: null, endedAt: null };
  const job = (state: Job["state"]): Job => ({
    id: "j", source: "s", repo: "r", base: "main", task: "t", agent: "a", priority: 0,
    attempts: 2, maxAttempts: 2, fence: 1, state, createdAt: 0, updatedAt: 0,
  });
  assert.equal(classify(record, job("lost"), true).kind, "failed");
  assert.equal(classify(record, job("queued"), false).kind, "pending");
  assert.equal(classify(record, job("queued"), true).kind, "decision");
  assert.equal(classify(record, job("running"), true).detail, "still running when the session closed");
  assert.equal(classify({ ...record, outcome: "landed" }, job("failed"), true).kind, "landed");
  assert.equal(classify(record, undefined, false).kind, "decision");
});

test("the sentence is a function of its input", () => {
  const input = {
    session: { id: "s", concurrency: 2, startedAt: START, deadlineAt: null },
    verdicts: [
      { issue: "x", kind: "failed" as const, detail: "line one\nline   two" },
      { issue: "y", kind: "decision" as const, detail: "d1" },
      { issue: "z", kind: "decision" as const, detail: "d2" },
    ],
    microUsd: 1_500_000,
    at: START + 61_000,
    closed: true,
    meanRunMs: null,
  };
  const text = sentence(input);
  assert.equal(text, sentence(structuredClone(input)));
  assert.equal(
    text,
    "Session s closed after 1m 1s: 3 issues, 1 failed (x: line one line two); " +
      "2 need a decision (y: d1; z: d2). Cost $1.5000.",
  );
});

/* The real runner, with a fake agent, in a real repository. */

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"]) {
  delete GIT_ENV[name];
}

test("a real session: a run per issue in the ledger, one session total, one sentence", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a", "b");
    const repo = join(dir, "repo");
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", env: GIT_ENV });
    git("init", "-b", "main");
    writeFileSync(join(repo, "README.md"), "base\n");
    git("add", "README.md");
    git("commit", "-m", "base");

    const agent = script(
      dir,
      "agent",
      `case "$2" in *b.md) echo broken; exit 3;; esac\n` +
        `cd "$1" && printf 'fine\\n' > fine.txt && git add fine.txt && git -c user.name=a -c user.email=a@example.com commit -q -m fine`,
    );
    const closed = await startSession(
      { issues: ["a", "b"], concurrency: 2, repo, id: "s1" },
      { cwd: dir, env: { ...process.env, AGENT_CMD: agent, LOOM_RUN_TIMEOUT_MS: "20000" }, now: Date.now },
    );
    assert.match(
      closed.sentence,
      /^Session s1 closed after \d+[ms]( \d+s)?: 2 issues, 1 failed \(b: exit 3\); 1 needs a decision \(a: ran clean on job\/s1-a; not landed\)\. Cost \$\d+\.\d{4}\.$/,
    );

    const ledger = Ledger.open(join(dir, "var/loom.db"));
    try {
      const runs = ledger.runs();
      assert.deepEqual(runs.map((r) => r.runId).sort(), ["s1-a#1", "s1-b#1"]);
      assert.ok(runs.every((r) => r.sessionId === "s1"));
      assert.deepEqual(ledger.report().bySession.map((b) => [b.key, b.runs]), [["s1", 2]]);
    } finally {
      ledger.close();
    }
    assert.equal(readFileSync(join(dir, "var/sessions/s1.md"), "utf8"), `${closed.sentence}\n`);
  });
});

test("a real session pushes and lands a green branch through the dispatcher's lander", async () => {
  await withTemp(async (dir) => {
    issues(dir, "a");
    const origin = join(dir, "origin.git");
    const seed = join(dir, "seed");
    const repo = join(dir, "repo");
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
    git(dir, "init", "--quiet", "--bare", "-b", "main", origin);
    git(dir, "clone", "--quiet", origin, seed);
    git(seed, "checkout", "--quiet", "-b", "main");
    mkdirSync(join(seed, ".loom"), { recursive: true });
    writeFileSync(join(seed, ".loom/checks"), "test -f a.txt\n");
    writeFileSync(join(seed, "README.md"), "base\n");
    git(seed, "add", ".loom/checks", "README.md");
    git(seed, "commit", "--quiet", "-m", "chore: start\n\ncharacter: flax");
    git(seed, "push", "--quiet", "origin", "main");
    git(dir, "clone", "--quiet", origin, repo);

    const agent = script(
      dir,
      "agent",
      `echo fine >> a.txt\ngit add a.txt\ngit -c user.name=loom-test -c user.email=loom-test@example.com commit --quiet -m 'feat: change\n\ncharacter: flax'\necho fine`,
    );
    const now = Date.now;
    const closed = await startSession(
      { issues: ["a"], concurrency: 1, repo, id: "s1" },
      {
        cwd: dir,
        env: { ...process.env, AGENT_CMD: agent, LOOM_RUN_TIMEOUT_MS: "20000" },
        now,
        forge: new LocalForge({ cwd: dir, env: process.env, now }),
      },
    );

    assert.match(
      closed.sentence,
      /^Session s1 closed after \d+[ms]( \d+s)?: 1 issue, 1 landed \(a\)\. Cost \$\d+\.\d{4}\.$/,
    );
    assert.equal(closed.clean, true);
    assert.equal(git(origin, "show", "main:a.txt").trim(), "fine");
    const db = LandDb.open(join(dir, "var/land.db"));
    try {
      const [record] = db.records();
      assert.equal(record?.outcome, "landed");
      assert.equal(record?.branch, "job/s1-a");
    } finally {
      db.close();
    }
  });
});
