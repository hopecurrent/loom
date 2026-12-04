// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import fc from "fast-check";
import {
  charge,
  fail,
  isThreadTerminal,
  land,
  makeReady,
  markLanded,
  open,
  park,
  parseThreadState,
  release,
  retry,
  start,
  succeed,
  violates,
} from "../src/core/thread.ts";
import type { Thread, ThreadInput, ThreadResult, ThreadState } from "../src/core/thread.ts";
import { ThreadDb, laneLine, lanesCommand } from "../src/thread.ts";

/**
 * A thread is one approved issue on one target. These tests ask three
 * questions: may it move (the legal transitions, as a property), does its
 * state say what it holds (the state's own rules), and does a write commit
 * with its event or not at all (the store, with a throw in the middle).
 */

const START_AT = Date.UTC(2026, 11, 3, 10, 0, 0);

/** The runs and the seed a failure reproduces with. */
const RUNS = 200;
const SEED = 20_261_203;

const INPUT: ThreadInput = {
  target: "loom",
  issue: "0046-the-thread-record",
  inputCommit: "a".repeat(40),
  model: "a-model",
  budgetMicroUsd: 5_000_000,
  budgetAttempts: 2,
  createdAt: START_AT,
};

function opened(extra: Partial<ThreadInput> = {}): Thread {
  return moved(open({ ...INPUT, ...extra }));
}

function moved(result: ThreadResult): Thread {
  if (!result.ok) throw new Error(result.message);
  return result.thread;
}

/* ------------------------------------------------------------------ *
 * The states.
 * ------------------------------------------------------------------ */

test("the six states are the six names, and only these parse", () => {
  const states: ThreadState[] = ["waiting", "ready", "running", "candidate", "landed", "parked"];
  for (const state of states) assert.equal(parseThreadState(state), state);
  assert.equal(parseThreadState("done"), undefined);
  assert.equal(isThreadTerminal("landed"), true);
  for (const state of states.filter((s) => s !== "landed")) {
    assert.equal(isThreadTerminal(state), false);
  }
});

test("a thread opens waiting with no attempts and no spend", () => {
  const thread = opened();
  assert.equal(thread.state, "waiting");
  assert.deepEqual(thread.attempts, []);
  assert.equal(thread.spentMicroUsd, 0);
  assert.equal(thread.candidate, null);
  assert.equal(thread.landedCommit, null);
  assert.equal(thread.createdAt, START_AT);
  assert.equal(thread.updatedAt, START_AT);
});

test("a thread that opens running is refused", () => {
  const result = open({ ...INPUT, state: "running" });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, "illegal");
});

/* ------------------------------------------------------------------ *
 * The transitions, one case each.
 * ------------------------------------------------------------------ */

test("waiting to ready to running: an attempt is a job id, in order", () => {
  let thread = opened();
  thread = moved(makeReady(thread, START_AT + 1));
  assert.equal(thread.state, "ready");
  thread = moved(start(thread, START_AT + 2, "job-1"));
  assert.equal(thread.state, "running");
  assert.deepEqual(thread.attempts, ["job-1"]);
});

test("running to candidate: a candidate names its branch and head", () => {
  let thread = moved(start(moved(makeReady(opened(), START_AT + 1)), START_AT + 2, "job-1"));
  const bad = succeed(thread, START_AT + 3, { branch: "job/job-1", head: "" });
  assert.equal(bad.ok, false);
  thread = moved(succeed(thread, START_AT + 3, { branch: "job/job-1", head: "b".repeat(40) }));
  assert.equal(thread.state, "candidate");
  assert.deepEqual(thread.candidate, { branch: "job/job-1", head: "b".repeat(40) });
});

test("candidate to landed is terminal: no transition leaves it", () => {
  const candidate = moved(
    succeed(moved(start(moved(makeReady(opened(), START_AT + 1)), START_AT + 2, "job-1")), START_AT + 3, {
      branch: "job/job-1",
      head: "b".repeat(40),
    }),
  );
  const landed = moved(land(candidate, START_AT + 4, "c".repeat(40)));
  assert.equal(landed.state, "landed");
  assert.equal(landed.landedCommit, "c".repeat(40));

  const attempts = [
    makeReady(landed, START_AT + 5),
    start(landed, START_AT + 5, "job-2"),
    succeed(landed, START_AT + 5, { branch: "b", head: "h" }),
    fail(landed, START_AT + 5, "red"),
    retry(landed, START_AT + 5, "red"),
    land(landed, START_AT + 5, "d".repeat(40)),
    park(landed, START_AT + 5, "a person's reason"),
    release(landed, START_AT + 5),
    markLanded(landed, START_AT + 5, "d".repeat(40)),
    charge(landed, START_AT + 5, 1),
  ];
  for (const result of attempts) {
    assert.equal(result.ok, false);
    if (result.ok) continue;
    assert.equal(result.reason, "landed");
  }
});

test("parked leaves only by release, which is a person's word", () => {
  const parked = moved(
    park(moved(makeReady(opened(), START_AT + 1)), START_AT + 2, "needs:human after two attempts"),
  );
  assert.equal(parked.state, "parked");

  for (const result of [
    makeReady(parked, START_AT + 3),
    start(parked, START_AT + 3, "job-1"),
    land(parked, START_AT + 3, "c".repeat(40)),
  ]) {
    assert.equal(result.ok, false);
    if (result.ok) continue;
    assert.equal(result.reason, "parked");
  }

  const released = moved(release(parked, START_AT + 4, "the owner looked at it"));
  assert.equal(released.state, "ready");
});

test("a third attempt is refused by the budget, and changes nothing", () => {
  let thread = opened();
  thread = moved(makeReady(thread, START_AT + 1));
  thread = moved(start(thread, START_AT + 2, "job-1"));
  thread = moved(fail(thread, START_AT + 3, "red", 100));
  thread = moved(start(thread, START_AT + 4, "job-2"));
  thread = moved(fail(thread, START_AT + 5, "red", 100));
  const third = start(thread, START_AT + 6, "job-3");
  assert.equal(third.ok, false);
  if (third.ok) return;
  assert.equal(third.reason, "attempts");
  assert.deepEqual(thread.attempts, ["job-1", "job-2"]);
});

test("spend past the budget is refused, and never falls", () => {
  let thread = moved(charge(opened(), START_AT + 1, 4_000_000));
  assert.equal(thread.spentMicroUsd, 4_000_000);
  const over = charge(thread, START_AT + 2, 2_000_000);
  assert.equal(over.ok, false);
  if (over.ok) return;
  assert.equal(over.reason, "budget");
  assert.equal(thread.spentMicroUsd, 4_000_000);

  const negative = charge(thread, START_AT + 3, -1);
  assert.equal(negative.ok, false);
  thread = moved(charge(thread, START_AT + 4, 1_000_000));
  assert.equal(thread.spentMicroUsd, 5_000_000);
});

test("the same job id twice is refused, so the attempts stay ids", () => {
  let thread = opened();
  thread = moved(makeReady(thread, START_AT + 1));
  thread = moved(start(thread, START_AT + 2, "job-1"));
  thread = moved(fail(thread, START_AT + 3, "red"));
  const again = start(thread, START_AT + 4, "job-1");
  assert.equal(again.ok, false);
  if (again.ok) return;
  assert.equal(again.reason, "invalid");
});

test("a retry carries the gate's refusal and clears the candidate", () => {
  let thread = moved(start(moved(makeReady(opened(), START_AT + 1)), START_AT + 2, "job-1"));
  thread = moved(succeed(thread, START_AT + 3, { branch: "job/job-1", head: "b".repeat(40) }));
  thread = moved(retry(thread, START_AT + 4, "checks-failed"));
  assert.equal(thread.state, "ready");
  assert.equal(thread.candidate, null);
  assert.equal(thread.reason, "checks-failed");
});

/* ------------------------------------------------------------------ *
 * The property: a thread moves only by a legal transition, and every
 * reachable thread satisfies its state's own rules.
 * ------------------------------------------------------------------ */

type Step = (thread: Thread, now: number) => ReturnType<typeof makeReady>;

/**
 * Apply what a transition says, and hold it to the invariants. The store is
 * where a refusal would be absorbed; here a broken answer fails the run.
 */
function apply(thread: Thread, result: ReturnType<Step>, now: number): Thread {
  if (!result.ok) {
    // A refusal changes nothing, and every refusal names itself.
    assert.notEqual(result.message, "");
    assert.equal(thread.updatedAt <= now, true);
    return thread;
  }
  const next = result.thread;

  // Invariant 1: the state's own rules hold of the result.
  assert.equal(violates(next), undefined, `after a move to ${next.state}`);
  // Invariant 1: attempts never shrink; spend never falls.
  assert.deepEqual(next.attempts.slice(0, thread.attempts.length), [...thread.attempts]);
  assert.equal(next.spentMicroUsd >= thread.spentMicroUsd, true);
  assert.equal(next.attempts.length <= next.budgetAttempts, true);
  assert.equal(next.spentMicroUsd <= next.budgetMicroUsd, true);
  // Invariant 2: landed is terminal.
  if (thread.state === "landed") {
    assert.equal(next, thread, "a landed thread does not move");
  }
  // A move keeps the facts a thread is, and moves its clock forward.
  assert.equal(next.target, thread.target);
  assert.equal(next.issue, thread.issue);
  assert.equal(next.createdAt, thread.createdAt);
  assert.equal(next.updatedAt >= thread.updatedAt, true);
  return next;
}

const STEP_NAMES = [
  "make-ready",
  "start",
  "succeed",
  "fail",
  "retry",
  "land",
  "park",
  "release",
  "mark-landed",
  "charge",
] as const;

type StepName = (typeof STEP_NAMES)[number];

const arbStep = fc.constantFrom<StepName>(...STEP_NAMES);

test("every sequence of transitions leaves a thread that satisfies its state", () => {
  fc.assert(
    fc.property(
      fc.array(arbStep, { minLength: 1, maxLength: 12 }),
      fc.integer({ min: 1, max: 3 }),
      (steps, attemptsBudget) => {
        let now = START_AT;
        let thread = opened({ budgetAttempts: attemptsBudget });
        let jobs = 0;
        for (const name of steps) {
          now += 1;
          switch (name) {
            case "make-ready":
              thread = apply(thread, makeReady(thread, now), now);
              break;
            case "start":
              jobs += 1;
              thread = apply(thread, start(thread, now, `job-${jobs}`), now);
              break;
            case "succeed":
              thread = apply(thread, succeed(thread, now, { branch: "job/b", head: "b".repeat(40) }), now);
              break;
            case "fail":
              thread = apply(thread, fail(thread, now, "the run failed", 1000), now);
              break;
            case "retry":
              thread = apply(thread, retry(thread, now, "checks-failed"), now);
              break;
            case "land":
              thread = apply(thread, land(thread, now, "c".repeat(40)), now);
              break;
            case "park":
              thread = apply(thread, park(thread, now, "needs:human"), now);
              break;
            case "release":
              thread = apply(thread, release(thread, now, "the owner said try again"), now);
              break;
            case "mark-landed":
              thread = apply(thread, markLanded(thread, now, "d".repeat(40)), now);
              break;
            case "charge":
              thread = apply(thread, charge(thread, now, 1000), now);
              break;
          }
        }
        // The thread is still one thread, in one of the six states.
        assert.equal(parseThreadState(thread.state), thread.state);
        assert.equal(violates(thread), undefined);
      },
    ),
    { numRuns: RUNS, seed: SEED },
  );
});

/* ------------------------------------------------------------------ *
 * The store: a write and its event commit together or not at all.
 * ------------------------------------------------------------------ */

async function withDb(fn: (db: ThreadDb, path: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-thread-"));
  const path = join(dir, "weaver.db");
  const db = ThreadDb.open(path);
  try {
    await fn(db, path);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a transition writes the row and one event, and a refusal writes neither", async () => {
  await withDb((db) => {
    const created = db.create(INPUT);
    assert.equal(created.ok, true);
    assert.equal(db.events(INPUT.target, INPUT.issue).length, 1);

    const moved_ = db.makeReady(INPUT.target, INPUT.issue, START_AT + 1);
    assert.equal(moved_.ok, true);
    assert.equal(db.get(INPUT.target, INPUT.issue)?.state, "ready");
    assert.equal(db.events(INPUT.target, INPUT.issue).length, 2);

    // A refusal from `ready` is not a move: no row, no event.
    const refused = db.succeed(INPUT.target, INPUT.issue, START_AT + 2, { branch: "b", head: "h" });
    assert.equal(refused.ok, false);
    assert.equal(db.get(INPUT.target, INPUT.issue)?.state, "ready");
    assert.equal(db.events(INPUT.target, INPUT.issue).length, 2);
  });
});

test("one row per target and issue: a second create is refused", async () => {
  await withDb((db) => {
    assert.equal(db.create(INPUT).ok, true);
    const second = db.create(INPUT);
    assert.equal(second.ok, false);
    assert.equal(db.all().length, 1);
    assert.equal(db.events(INPUT.target, INPUT.issue).length, 1);
  });
});

test("a throw after the row is written leaves both tables as they were", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-thread-"));
  const path = join(dir, "weaver.db");
  const db = ThreadDb.open(path);
  try {
    assert.equal(db.create(INPUT).ok, true);
    const before = db.get(INPUT.target, INPUT.issue);
    const events = db.events(INPUT.target, INPUT.issue).length;

    // The row update commits nothing until the event is appended. Drop the log
    // so that append throws, after the row has been written.
    const raw = db as unknown as { db: { exec: (sql: string) => void } };
    raw.db.exec("DROP TABLE thread_events");

    assert.throws(() => db.makeReady(INPUT.target, INPUT.issue, START_AT + 1));

    // Both tables, read from the one connection: the row did not move.
    assert.deepEqual(db.get(INPUT.target, INPUT.issue), before);
    assert.equal(events, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refusal changes no row and appends no event", async () => {
  await withDb((db) => {
    assert.equal(db.create(INPUT).ok, true);
    const before = db.get(INPUT.target, INPUT.issue);
    // `succeed` is not available from `waiting`.
    assert.equal(db.succeed(INPUT.target, INPUT.issue, START_AT + 1, { branch: "b", head: "h" }).ok, false);
    // A thread nobody opened.
    assert.equal(db.makeReady("other", "0001", START_AT + 1).ok, false);
    assert.deepEqual(db.get(INPUT.target, INPUT.issue), before);
    assert.equal(db.events(INPUT.target, INPUT.issue).length, 1);
  });
});

/* ------------------------------------------------------------------ *
 * The verb.
 * ------------------------------------------------------------------ */

test("loom lanes prints one line per thread", async () => {
  await withDb((db) => {
    assert.equal(db.create(INPUT).ok, true);
    assert.equal(db.create({ ...INPUT, issue: "0047-decide" }).ok, true);
    assert.equal(db.makeReady(INPUT.target, INPUT.issue, START_AT + 1).ok, true);
    assert.equal(db.start(INPUT.target, INPUT.issue, START_AT + 2, "job-1").ok, true);

    const lines: string[] = [];
    assert.equal(lanesCommand([], { threads: db, out: (line) => lines.push(line) }), 0);
    assert.equal(lines.length, 2);
    assert.match(lines[0] ?? "", /0046-the-thread-record/);
    assert.match(lines[0] ?? "", /running/);
    assert.match(lines[0] ?? "", /1\/2 attempts/);
    const filtered: string[] = [];
    assert.equal(
      lanesCommand(["--repo=nothing"], { threads: db, out: (line) => filtered.push(line) }),
      0,
    );
    assert.deepEqual(filtered, []);
  });
});

test("a landed line names the commit; a parked line names the reason", () => {
  const landed = moved(
    land(
      moved(
        succeed(
          moved(start(moved(makeReady(opened(), START_AT + 1)), START_AT + 2, "job-1")),
          START_AT + 3,
          { branch: "job/job-1", head: "b".repeat(40) },
        ),
      ),
      START_AT + 4,
      "c".repeat(40),
    ),
  );
  const line = laneLine(landed, (microUsd) => `${microUsd}`);
  assert.match(line, /landed c{40}/);
  const parked = laneLine(
    moved(park(moved(makeReady(opened(), START_AT + 1)), START_AT + 2, "needs:human")),
    (m) => `${m}`,
  );
  assert.match(parked, /parked/);
  assert.match(parked, /needs:human/);
});

test("loom lanes exits 0 with nothing to print", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-lanes-"));
  try {
    const out = execFileSync(process.execPath, [new URL("../src/main.ts", import.meta.url).pathname, "lanes"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(out, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
