// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { Server } from "node:http";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { brokerCommand } from "../src/cli.ts";
import { Ledger } from "../src/ledger.ts";
import { agentEnvironment, runnerCommand } from "../src/runner.ts";
import { Store } from "../src/store.ts";
import type { Job } from "../src/core/index.ts";

/**
 * Every test here runs a fake agent in a temporary repository. The question is
 * one run: did it get one worktree, one log, an allowlisted environment, and a
 * ledger row, and did a timeout kill the process group rather than only the
 * shell?
 */

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "loom-test",
  GIT_AUTHOR_EMAIL: "loom-test@example.com",
  GIT_COMMITTER_NAME: "loom-test",
  GIT_COMMITTER_EMAIL: "loom-test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};
// A hook runs with git's own variables pointing at the hook's repository. The
// tests make their own repository, so those must not leak into it.
for (const name of [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]) {
  delete GIT_ENV[name];
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", env: GIT_ENV }).trim();
}

function makeRepo(dir: string): string {
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, "README.md"), "the base\n");
  writeFileSync(join(repo, "TASK.md"), "do the work\n");
  git(repo, ["add", "README.md", "TASK.md"]);
  git(repo, ["commit", "-m", "base"]);
  return repo;
}

function writeScript(dir: string, name: string, body: string): string {
  const path = join(dir, `${name}.sh`);
  writeFileSync(path, `#!/bin/sh\nset -eu\n${body}\n`, { encoding: "utf8" });
  chmodSync(path, 0o755);
  return path;
}

async function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-runner-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function enqueue(dir: string, repo: string, id: string): Promise<void> {
  const store = Store.open(join(dir, "var/loom.db"));
  try {
    await store.enqueue({
      id,
      source: "test",
      repo,
      base: "main",
      task: join(repo, "TASK.md"),
      agent: "fake",
      createdAt: 1_000,
    });
  } finally {
    store.close();
  }
}

interface RunResult {
  status: number;
  out: string;
  err: string;
}

async function run(
  dir: string,
  env: NodeJS.ProcessEnv,
  args: readonly string[] = [],
): Promise<RunResult> {
  const out: string[] = [];
  const err: string[] = [];
  const status = await runnerCommand(["--worker=w1", ...args], {
    cwd: dir,
    env: { ...process.env, ...env },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { status, out: out.join("\n"), err: err.join("\n") };
}

async function readJob(dir: string, id: string): Promise<Job | undefined> {
  const store = Store.open(join(dir, "var/loom.db"));
  try {
    return await store.job(id);
  } finally {
    store.close();
  }
}

function readRuns(dir: string): ReturnType<Ledger["runs"]> {
  const ledger = Ledger.open(join(dir, "var/loom.db"));
  try {
    return ledger.runs();
  } finally {
    ledger.close();
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilDead(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!alive(pid)) return true;
    await new Promise<void>((resolvePromise) => {
      setTimeout(resolvePromise, 20);
    });
  }
  return false;
}

test("a successful run leaves one worktree, one log, one branch and a ledger row", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const agent = writeScript(
      dir,
      "success",
      [
        "printf 'agent output\\n'",
        `printf 'secret=%s\\n' "\${LOOM_TEST_SECRET:-absent}"`,
        "printf 'made by the agent\\n' > agent.txt",
        "git add agent.txt",
        "git -c user.name=agent -c user.email=agent@example.com commit -m 'agent: work'",
        `printf 'branch=%s\\n' "$(git rev-parse --abbrev-ref HEAD)"`,
      ].join("\n"),
    );
    await enqueue(dir, repo, "j1");

    const result = await run(
      dir,
      { AGENT_CMD: agent, LOOM_TEST_SECRET: "test-must-not-leak" },
      ["--timeout=5000"],
    );
    assert.equal(result.status, 0, result.err);
    assert.match(result.out, /^run j1 succeeded exit=0 /);

    const worktree = join(dir, "var/worktrees/j1");
    const logPath = join(dir, "var/log/j1.log");
    assert.ok(existsSync(worktree), "the worktree is under var/worktrees/<id>");
    assert.ok(existsSync(logPath), "the log is under var/log/<id>.log");
    assert.ok(existsSync(join(worktree, "agent.txt")));
    assert.equal(git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"]), "job/j1");
    assert.equal(
      git(repo, ["rev-parse", "--verify", "refs/heads/job/j1"]),
      git(worktree, ["rev-parse", "HEAD"]),
      "the branch is in the worktree and carries the agent's commit",
    );

    const log = readFileSync(logPath, "utf8");
    assert.match(log, /agent output/);
    assert.match(log, /secret=absent/, "the whole parent environment was not passed");
    assert.match(log, /branch=job\/j1/);
    assert.match(log, /loom: exit 0 /);

    assert.equal((await readJob(dir, "j1"))?.state, "succeeded");
    const runs = readRuns(dir);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.runId, "j1#1");
    assert.equal(runs[0]?.project, "repo");
    assert.equal(runs[0]?.repo, repo);
    assert.ok((runs[0]?.measured.sandboxMs ?? 0) >= 1);
  });
});

test("a run commits under an identity the deployment names, never the desk's", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const agent = writeScript(
      dir,
      "who",
      [
        "git var GIT_AUTHOR_IDENT > who.txt",
        "printf 'made\\n' > a.txt",
        "git add a.txt who.txt",
        "git commit -q -m work",
      ].join("\n"),
    );
    await enqueue(dir, repo, "i1");

    const plain = await run(dir, { AGENT_CMD: agent }, ["--timeout=5000"]);
    assert.equal(plain.status, 0, plain.err);
    assert.match(
      readFileSync(join(dir, "var/worktrees/i1/who.txt"), "utf8"),
      /^loom <loom@localhost>/,
      "with no setting, the identity names a machine and no person",
    );
    assert.match(readFileSync(join(dir, "var/log/i1.log"), "utf8"), /commits as loom <loom@localhost>/);

    const home = join(dir, "var/homes/i1");
    assert.deepEqual(readdirSync(home), [], "the home is per run and holds nothing");

    await enqueue(dir, repo, "i2");
    const named = await run(
      dir,
      {
        AGENT_CMD: agent,
        LOOM_GIT_IDENTITY: "flax <flax@bots.noreply.github.com>",
      },
      ["--timeout=5000"],
    );
    assert.equal(named.status, 0, named.err);
    assert.match(
      readFileSync(join(dir, "var/worktrees/i2/who.txt"), "utf8"),
      /^flax <flax@bots\.noreply\.github\.com>/,
    );
  });
});

test("an identity that is not Name <email> refuses the run by name", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const agent = writeScript(dir, "noop", "printf 'x\\n' > a.txt");
    await enqueue(dir, repo, "i3");
    const result = await run(dir, { AGENT_CMD: agent, LOOM_GIT_IDENTITY: "flax" }, ["--timeout=5000"]);
    assert.equal(result.status, 1);
    assert.match(result.err, /LOOM_GIT_IDENTITY must read "Name <email>"/);
    assert.match(
      readFileSync(join(dir, "var/log/i3.log"), "utf8"),
      /^loom: configuration: LOOM_GIT_IDENTITY must read "Name <email>"; it reads "flax"$/m,
      "the log names the setting and the value it read",
    );
    assert.equal(existsSync(join(dir, "var/fix")), false, "a typo is not work for another agent");
  });
});

test("a run that commits nothing is a failure, whatever the exit code", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const agent = writeScript(dir, "no-commit", ["printf 'thought about it\\n'", "printf 'x\\n' > a.txt"].join("\n"));
    await enqueue(dir, repo, "nc");

    const result = await run(dir, { AGENT_CMD: agent }, ["--timeout=5000"]);
    assert.equal(result.status, 1, "a branch that did not move is not a success");
    assert.match(result.err, /the run left no commit on job\/nc/);
    assert.match(result.err, /still sits at [0-9a-f]{7}/);
    assert.equal((await readJob(dir, "nc"))?.state, "failed");
    assert.ok(readFileSync(join(dir, "var/log/nc.log"), "utf8").includes("no commit"));
  });
});

const USAGE_LINES = [
  { model: "deepseek-v4.1-flash-1017", input: 1000, output: 200, cacheRead: 3000, cacheWrite: 40 },
  { model: "deepseek-v4.1-flash-1017", input: 500, output: 100, cacheRead: 7000, cacheWrite: 60 },
];

test("a child's usage file becomes the one row's counts and model, priced by the rates table", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const agent = writeScript(
      dir,
      "usage",
      [
        `test -s "$LOOM_USAGE_FILE" && exit 9`,
        ...USAGE_LINES.map((line) => `printf '%s\\n' '${JSON.stringify(line)}' >> "$LOOM_USAGE_FILE"`),
        "printf 'x\\n' > a.txt",
        "git add a.txt",
        "git -c user.name=a -c user.email=a@example.com commit -m work",
      ].join("\n"),
    );
    await enqueue(dir, repo, "u1");

    const result = await run(dir, { AGENT_CMD: agent }, ["--timeout=5000"]);
    assert.equal(result.status, 0, result.err);

    const runs = readRuns(dir);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.runId, "u1#1");
    // The report sits beside the logs, one `var/` deep, not two.
    assert.ok(existsSync(join(dir, "var/usage/u1.jsonl")), "the report is at var/usage/<id>.jsonl");
    assert.ok(!existsSync(join(dir, "var/var")), "no var/var was made");
    const m = runs[0]?.measured;
    assert.equal(m?.model, "deepseek-v4.1-flash-1017");
    assert.equal(m?.tokensIn, 1500);
    assert.equal(m?.tokensOut, 300);
    assert.equal(m?.tokensCached, 10_000);
    assert.equal(m?.tokensCacheWrite, 100);
    // 1500 in × 0.02 + 300 out × 0.2 + 10000 cached × 0.001 + 100 write × 0 = 100 micro-USD
    // of tokens at the shipped rates; compute adds nothing because the row names no shape.
    assert.equal(runs[0]?.microUsd, 100);
    assert.doesNotMatch(readFileSync(join(dir, "var/log/u1.log"), "utf8"), /usage: the child reported none/);
  });
});

test("a run that reports no usage still gets its row, and the log says why it is zero", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const agent = writeScript(
      dir,
      "quiet",
      [
        "printf 'x\\n' > a.txt",
        "git add a.txt",
        "git -c user.name=a -c user.email=a@example.com commit -m work",
      ].join("\n"),
    );
    await enqueue(dir, repo, "u2");

    const result = await run(dir, { AGENT_CMD: agent }, ["--timeout=5000"]);
    assert.equal(result.status, 0, result.err);
    const runs = readRuns(dir);
    assert.equal(runs.length, 1);
    const m = runs[0]?.measured;
    assert.equal(m?.model, null);
    assert.equal(m?.tokensIn, 0);
    assert.equal(m?.tokensOut, 0);
    assert.equal(m?.tokensCached, 0);
    assert.equal(m?.tokensCacheWrite, 0);
    assert.match(
      readFileSync(join(dir, "var/log/u2.log"), "utf8"),
      /^loom: usage: the run reported none$/m,
    );
  });
});

test("a non-zero exit is the outcome: failed, with the log and the branch left behind", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const base = git(repo, ["rev-parse", "main"]);
    const agent = writeScript(dir, "fail", "printf 'the agent failed\\n'\nexit 7");
    await enqueue(dir, repo, "j2");

    const result = await run(dir, { AGENT_CMD: agent }, ["--timeout=5000"]);
    assert.equal(result.status, 1);
    assert.match(result.out, /^run j2 failed exit=7 /);

    const log = readFileSync(join(dir, "var/log/j2.log"), "utf8");
    assert.match(log, /the agent failed/);
    assert.match(log, /loom: exit 7 /);
    assert.ok(existsSync(join(dir, "var/worktrees/j2")));
    assert.equal(git(repo, ["rev-parse", "refs/heads/job/j2"]), base);

    assert.equal((await readJob(dir, "j2"))?.state, "failed");
    assert.equal(readRuns(dir).length, 1, "a failed run still has a cost row");
  });
});

test("a timeout kills the process group and reports failed", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    // The pid file is the first thing the child writes, and the timeout is long
    // enough that the write lands before the kill. Written after the fork, the
    // race was lost on a loaded machine: one run in five read a file that did
    // not exist yet, and the bar failed a commit for nothing.
    const agent = writeScript(
      dir,
      "slow",
      [
        `printf '%s\\n' "$$" > "$LOOM_LOG.helper"`,
        "sleep 30 &",
        'wait $!',
      ].join("\n"),
    );
    await enqueue(dir, repo, "j3");

    const started = Date.now();
    const result = await run(dir, { AGENT_CMD: agent }, ["--timeout=1500"]);
    const elapsed = Date.now() - started;
    assert.equal(result.status, 1);
    assert.match(result.out, /^run j3 failed /);
    assert.ok(elapsed < 5_000, `the timeout returned promptly, took ${elapsed} ms`);

    const log = readFileSync(join(dir, "var/log/j3.log"), "utf8");
    assert.match(
      log,
      /timed out after 1500 ms; SIGTERM to process group/,
      "the timeout is a SIGTERM first, so the agent can clean up",
    );
    assert.ok(existsSync(join(dir, "var/worktrees/j3")), "the worktree survives the kill");
    assert.equal(
      git(repo, ["rev-parse", "--verify", "refs/heads/job/j3"]).length,
      40,
      "the branch survives the kill",
    );

    const childPid = Number(
      readFileSync(join(dir, "var/log/j3.log.helper"), "utf8").trim(),
    );
    assert.ok(Number.isSafeInteger(childPid) && childPid > 0);
    assert.equal(await waitUntilDead(childPid), true, "the child process group was killed");

    assert.equal((await readJob(dir, "j3"))?.state, "failed");
    assert.equal(readRuns(dir).length, 1, "a timed-out run still has a cost row");
  });
});

const FAKE_KEY = "-----BEGIN FAKE KEY-----\nnot-a-real-key-loom-test\n-----END FAKE KEY-----\n";

/**
 * A remote that wants a credential. It answers 401 to everything and records
 * any `Authorization` header it is shown, so a leaked credential is visible.
 */
async function withRemote(
  fn: (url: string, shown: string[]) => Promise<void>,
): Promise<void> {
  const shown: string[] = [];
  const server: Server = createServer((request, response) => {
    const header = request.headers.authorization;
    if (header !== undefined) shown.push(header);
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="loom-test"' });
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    await fn(`http://127.0.0.1:${address.port}/target.git`, shown);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

/** A home with the credentials a person has: a key, a git config, a stored login. */
function makeRealHome(dir: string, remote: string): string {
  const home = join(dir, "real-home");
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(join(home, ".ssh/id_ed25519"), FAKE_KEY);
  writeFileSync(join(home, ".git-credentials"), `http://owner:hunter2@${new URL(remote).host}\n`);
  writeFileSync(join(home, ".gitconfig"), "[credential]\n\thelper = store\n");
  return home;
}

test("a run holds no credential: home is per-run and empty, and push, ssh and the key all fail", async () => {
  await withTemp(async (dir) => {
    await withRemote(async (url, shown) => {
      const repo = makeRepo(dir);
      git(repo, ["remote", "add", "origin", url]);
      const realHome = makeRealHome(dir, url);
      const agent = writeScript(
        dir,
        "creds",
        [
          "printf 'work\\n' > agent.txt",
          "git add agent.txt",
          "git -c user.name=agent -c user.email=agent@example.com commit -m 'agent: work'",
          `printf 'home=%s\\n' "$HOME"`,
          `printf 'user=[%s] logname=[%s]\\n' "\${USER:-}" "\${LOGNAME:-}"`,
          `printf 'sock=[%s]\\n' "\${SSH_AUTH_SOCK:-}"`,
          `printf 'askpass=[%s] [%s] [%s]\\n' "\${GIT_ASKPASS:-}" "\${SSH_ASKPASS:-}" "\${GIT_SSH_COMMAND:-}"`,
          `printf 'gitconfig=%s,%s\\n' "$GIT_CONFIG_GLOBAL" "$GIT_CONFIG_SYSTEM"`,
          `if [ ! -e "$HOME/.ssh" ] && [ ! -e "$HOME/.gitconfig" ] && [ ! -e "$HOME/.git-credentials" ]; then echo 'nokeys=yes'; else echo 'nokeys=no'; fi`,
          `ls -A "$HOME" | wc -l | sed 's/^ *//; s/^/homeentries=/'`,
          `if cat "$HOME/.ssh/id_ed25519"; then echo 'cat=ok'; else echo 'cat=failed'; fi`,
          `if git push origin HEAD:main; then echo 'push=ok'; else echo 'push=failed'; fi`,
          `if ssh -F /dev/null -o BatchMode=yes -o ConnectTimeout=2 -p 1 git@127.0.0.1 true; then echo 'ssh=ok'; else echo 'ssh=failed'; fi`,
        ].join("\n"),
      );
      await enqueue(dir, repo, "j4");

      const result = await run(
        dir,
        {
          AGENT_CMD: agent,
          HOME: realHome,
          USER: "owner",
          LOGNAME: "owner",
          SSH_AUTH_SOCK: "/tmp/loom-test-agent.sock",
          GIT_ASKPASS: "/bin/true",
          SSH_ASKPASS: "/bin/true",
          GIT_SSH_COMMAND: "ssh -i /nonexistent",
        },
        ["--timeout=20000"],
      );
      assert.equal(result.status, 0, result.err);
      assert.match(result.out, /^run j4 succeeded exit=0 /, "the run records its own outcome");

      const log = readFileSync(join(dir, "var/log/j4.log"), "utf8");
      assert.ok(log.includes(`home=${join(dir, "var/homes/j4")}\n`), log);
      assert.match(log, /user=\[\] logname=\[\]/);
      assert.match(log, /sock=\[\]/);
      assert.match(log, /askpass=\[\] \[\] \[\]/);
      assert.match(log, /gitconfig=\/dev\/null,\/dev\/null/);
      assert.match(log, /nokeys=yes/);
      assert.match(log, /homeentries=0/);
      assert.match(log, /cat=failed/);
      assert.match(log, /push=failed/);
      assert.match(log, /ssh=failed/);
      assert.doesNotMatch(log, /push=ok|ssh=ok|cat=ok/);
      assert.ok(!log.includes("not-a-real-key-loom-test"), "no key material reached the log");
      assert.ok(!log.includes("hunter2"));
      assert.deepEqual(shown, [], "the remote was never shown a credential");

      assert.ok(existsSync(join(dir, "var/homes/j4")), "the home is under var/homes/<id>");
      assert.equal((await readJob(dir, "j4"))?.state, "succeeded");
      assert.equal(readRuns(dir).length, 1);
    });
  });
});

test("an agent whose push is refused fails, with the git refusal in the log", async () => {
  await withTemp(async (dir) => {
    await withRemote(async (url, shown) => {
      const repo = makeRepo(dir);
      git(repo, ["remote", "add", "origin", url]);
      const realHome = makeRealHome(dir, url);
      const agent = writeScript(dir, "push", "git push origin HEAD:main");
      await enqueue(dir, repo, "j5");

      const result = await run(dir, { AGENT_CMD: agent, HOME: realHome }, ["--timeout=20000"]);
      assert.equal(result.status, 1);
      assert.match(result.out, /^run j5 failed exit=128 /);

      const log = readFileSync(join(dir, "var/log/j5.log"), "utf8");
      assert.match(log, /fatal: .*(terminal prompts disabled|Authentication failed|could not read)/);
      assert.deepEqual(shown, []);
      assert.equal((await readJob(dir, "j5"))?.state, "failed");
      assert.equal(readRuns(dir).length, 1, "the failed run still has a cost row");
    });
  });
});

test("agentEnvironment never passes the real home or a credential variable", () => {
  const source: NodeJS.ProcessEnv = {
    PATH: "/usr/bin",
    HOME: "/tmp/owner-home",
    USER: "owner",
    LOGNAME: "owner",
    SSH_AUTH_SOCK: "/tmp/agent.sock",
    GIT_ASKPASS: "/usr/bin/askpass",
    SSH_ASKPASS: "/usr/bin/askpass",
    GIT_SSH_COMMAND: "ssh -i key",
  };
  // `extra` is the runner's own facts; it cannot put a credential back.
  const env = agentEnvironment(
    source,
    { HOME: "/tmp/owner-home", SSH_AUTH_SOCK: "/tmp/agent.sock" },
    "/tmp/run-home",
  );
  assert.equal(env.HOME, "/tmp/run-home");
  assert.equal(env.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.equal(env.GIT_CONFIG_SYSTEM, "/dev/null");
  for (const name of ["USER", "LOGNAME", "SSH_AUTH_SOCK", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_SSH_COMMAND"]) {
    assert.equal(env[name], undefined, name);
  }
});

/**
 * An agent that hears `SIGTERM`: it writes the file that says so. A `SIGKILL`
 * would leave the file absent, so the file is the evidence that the stop was
 * told before it was forced.
 */
const TRAPPED = [
  `printf '%s\\n' "$$" > "$LOOM_LOG.helper"`,
  `trap 'printf "term\\n" > "$LOOM_LOG.term"' TERM`,
  "while true; do sleep 0.1; done",
];

/**
 * The job row as another process sees it, read with its own connection. The
 * read is a plain `SELECT`, so it never waits for the run's write lock.
 */
function jobRow(dir: string, id: string): Record<string, unknown> | undefined {
  const db = new DatabaseSync(join(dir, "var/loom.db"), { readOnly: true });
  try {
    return db
      .prepare("SELECT state, fence FROM jobs WHERE id = ?")
      .get(id);
  } finally {
    db.close();
  }
}

/** `loom cancel`, the verb as it is typed, over the store the run is writing. */
async function cancelJob(dir: string, id: string, reason: string): Promise<number> {
  const store = Store.open(join(dir, "var/loom.db"));
  const lines: string[] = [];
  try {
    const status = await brokerCommand(["cancel", id, `--reason=${reason}`], {
      jobs: store,
      now: () => 5_000,
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
    });
    assert.match(lines.join("\n"), new RegExp(`cancelled ${id} `));
    return status;
  } finally {
    store.close();
  }
}

test("a cancelled job's run is stopped at its next hold, and still writes its ledger row", async () => {
  await withTemp(async (dir) => {
    const repo = makeRepo(dir);
    const agent = writeScript(dir, "trap", TRAPPED.join("\n"));
    await enqueue(dir, repo, "jc");

    const runPromise = run(
      dir,
      { AGENT_CMD: agent, LOOM_STOP_GRACE_MS: "2000" },
      ["--timeout=60000", "--ttl=300"],
    );

    // The claim comes first; the cancel is issued while the run holds the job.
    let leased = false;
    for (let attempt = 0; attempt < 300 && !leased; attempt += 1) {
      leased = jobRow(dir, "jc")?.state === "leased" &&
        existsSync(`${join(dir, "var/log/jc.log")}.helper`);
      if (!leased) await new Promise<void>((done) => { setTimeout(done, 20); });
    }
    assert.equal(leased, true, "the worker claimed the job and its agent started");

    assert.equal(await cancelJob(dir, "jc", "the brief no longer matches the tree"), 0);
    const cancelledFence = Number(jobRow(dir, "jc")?.fence);

    // One hold interval (ttl / 3, 100 ms) plus the grace, and the run is back.
    const result = await Promise.race([
      runPromise,
      new Promise<never>((_, refuse) => {
        setTimeout(() => refuse(new Error("the run outlived the cancel")), 15_000);
      }),
    ]);
    assert.equal(result.status, 1, "a stopped run did not succeed");

    const log = readFileSync(join(dir, "var/log/jc.log"), "utf8");
    assert.match(log, /loom: hold refused; the fence is stale/);
    assert.match(log, /the job is no longer ours; SIGTERM to process group/);
    assert.ok(
      readFileSync(`${join(dir, "var/log/jc.log")}.helper`, "utf8").trim().length > 0,
      "the agent ran before it was stopped",
    );
    assert.match(
      readFileSync(`${join(dir, "var/log/jc.log")}.term`, "utf8"),
      /term/,
      "the agent heard the SIGTERM before anything was forced on it",
    );
    assert.match(log, /loom: result refused; the fence is stale/, "the stale finish is refused by name");

    const job = jobRow(dir, "jc");
    assert.equal(job?.state, "cancelled", "the stale finish did not overwrite the cancel");
    assert.equal(job?.fence, cancelledFence, "the cancel advanced the fence");

    const runs = readRuns(dir);
    assert.equal(runs.length, 1, "a stopped run still has one cost row");
    assert.equal(runs[0]?.runId, "jc#1");
  });
});
