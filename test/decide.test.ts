// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import {
  ACTION_KINDS,
  THREAD_STATES,
  decide,
  fail,
  isTerminal,
  land,
  makeReady,
  open,
  park,
  start,
  succeed,
} from "../src/core/index.ts";
import type {
  Action,
  Job,
  Lease,
  Thread,
  ThreadInput,
  ThreadResult,
  ThreadState,
  View,
} from "../src/core/index.ts";

/**
 * `decide` answers the canonization loop's signals from one view.
 *
 * 0057 adds intent: an approved issue with no thread opens one, and a thread
 * whose blockers have all landed is enqueued when it has no live attempt. An
 * issue file that moved cancels the live attempt before the next one starts.
 *
 * 0058 adds budget and cost: a thread that reached its spend or its attempts
 * is parked with the number in the reason, no `enqueue` is given once the day's
 * spend reached its cap, and an `enqueue` never names a model outside the
 * allowed list.
 *
 * 0059 adds liveness and the runner: a lease past its deadline is reaped, and
 * a run that failed for `configuration` or `over-budget` parks its thread.
 *
 * 0060 adds the gate, canon and evidence: a land the gate refused for
 * `checks-failed`, `policy` or a conflict gives the next attempt, and an
 * attempt that ended `succeeded` naming no candidate parks its thread.
 *
 * The model is a plain map of the stores a view is read from, plus `apply`,
 * which writes one action into the map and returns the view the stores now
 * produce. A property generates a map, applies what `decide` returns, and
 * calls `decide` again on the result.
 */

const START_AT = Date.UTC(2026, 11, 3, 10, 0, 0);

/** The runs and the seed a failure reproduces with. */
const RUNS = 200;
const SEED = 20_261_203;

const MODEL = "a-model";
const TARGET = "loom";
const COMMIT = "a".repeat(40);
const MOVED = "d".repeat(40);
const HEAD = "b".repeat(40);
const LANDED_AT = "c".repeat(40);

/**
 * The stores a view is read from, as the model keeps them.
 *
 * A job and a lease are found from the thread that names them, so the model
 * keeps the job's issue beside the job. A thread is keyed by its target and
 * issue, as the store keys it.
 */
export interface Model {
  approved: Map<string, View["approved"][number]>;
  threads: Map<string, Thread>;
  jobs: Map<string, Job>;
  /** The issue each job is an attempt of. */
  jobIssue: Map<string, string>;
  leases: Map<string, Lease>;
  worktrees: Map<string, string>;
  /** The lander's record, in the order it tried each land. */
  lands: Array<{ base: string; branch: string; head: string; landed: boolean }>;
  main: string;
  spentTodayMicroUsd: number;
  dayCapMicroUsd: number;
  models: readonly string[];
}

function emptyModel(): Model {
  return {
    approved: new Map(),
    threads: new Map(),
    jobs: new Map(),
    jobIssue: new Map(),
    leases: new Map(),
    worktrees: new Map(),
    lands: [],
    main: HEAD,
    spentTodayMicroUsd: 0,
    dayCapMicroUsd: 50_000_000,
    models: [MODEL],
  };
}

function key(target: string, issue: string): string {
  return `${target}\u0000${issue}`;
}

function sorted<T extends { id: string }>(rows: Iterable<T>): T[] {
  return [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The view the stores produce. Sorted, so the same model gives one view. */
export function viewOf(model: Model): View {
  return {
    approved: sorted(model.approved.values()),
    threads: [...model.threads.values()].sort((a, b) =>
      a.target !== b.target
        ? a.target < b.target ? -1 : 1
        : a.issue < b.issue ? -1 : a.issue > b.issue ? 1 : 0,
    ),
    jobs: sorted(model.jobs.values()),
    leases: [...model.leases.values()].sort((a, b) => (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0)),
    main: model.main,
    spentTodayMicroUsd: model.spentTodayMicroUsd,
    dayCapMicroUsd: model.dayCapMicroUsd,
    models: model.models,
    worktrees: [...model.worktrees.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, job]) => ({ job, path })),
    lands: model.lands.map((land) => ({ ...land })),
  };
}

/**
 * Write one action into the model. A store refuses what the core refuses, and
 * a refused write changes nothing, exactly as `src/thread.ts` does.
 */
export function apply(model: Model, action: Action, now: number): Model {
  const next: Model = {
    ...model,
    approved: new Map(model.approved),
    threads: new Map(model.threads),
    jobs: new Map(model.jobs),
    jobIssue: new Map(model.jobIssue),
    leases: new Map(model.leases),
    worktrees: new Map(model.worktrees),
    lands: model.lands.map((land) => ({ ...land })),
  };
  switch (action.kind) {
    case "open-thread": {
      const issue = model.approved.get(action.issue);
      if (issue === undefined) return model;
      // One thread per target and issue; a second is refused, not replaced.
      if (model.threads.has(key(action.target, action.issue))) return model;
      const input: ThreadInput = {
        target: action.target,
        issue: action.issue,
        inputCommit: action.inputCommit,
        model: action.model,
        budgetMicroUsd: 5_000_000,
        budgetAttempts: 2,
        createdAt: now,
      };
      const opened = open(input);
      if (!opened.ok) return model;
      next.threads.set(key(action.target, action.issue), opened.thread);
      return next;
    }
    case "enqueue": {
      const thread = model.threads.get(key(action.target, action.issue));
      if (thread === undefined) return model;
      // A job id and a live attempt are both facts the store refuses.
      if (model.jobs.has(action.job)) return model;
      if (liveJob(thread, model) !== undefined) return model;
      // A `waiting` thread is started once its blockers have landed, and the
      // tick makes the move to `ready` before it queues the attempt
      // (`enqueueAttempt`, `JOB-waiting-starts`); the model makes it too.
      const ready = thread.state === "waiting" ? makeReady(thread, now) : { ok: true as const, thread };
      if (!ready.ok) return model;
      const started = start(ready.thread, now, action.job, action.model);
      if (!started.ok) return model;
      // The attempt runs from the commit the issue is approved at, so the
      // thread's input commit follows the issue when it moves. The store's
      // `start` carries this (0062); the model writes it here.
      const commit = model.approved.get(action.issue)?.commit ?? thread.inputCommit;
      next.threads.set(key(thread.target, thread.issue), { ...started.thread, inputCommit: commit });
      next.jobs.set(action.job, job(action.job, thread.target, now));
      next.jobIssue.set(action.job, action.issue);
      return next;
    }
    case "cancel": {
      const existing = model.jobs.get(action.job);
      if (existing === undefined) return model;
      next.jobs.set(action.job, { ...existing, state: "cancelled", updatedAt: now });
      next.leases.delete(action.job);
      // The attempt is over, so its thread goes back to `ready` for the next
      // one. The store writes that as the run's result (`fail`); the tick does
      // it here, and the thread's input commit stays where it was.
      const holder = [...next.threads.entries()].find(([, thread]) => thread.attempts.includes(action.job));
      if (holder !== undefined) {
        const [at, thread] = holder;
        const failed = fail(thread, now, `the job was cancelled`);
        if (failed.ok) next.threads.set(at, failed.thread);
      }
      return next;
    }
    case "reap": {
      next.leases.delete(action.job);
      return next;
    }
    case "land": {
      // A target spends a land from the day's sum, whatever it costs, so a
      // view at its cap applies no land: the candidate waits for tomorrow.
      if (model.spentTodayMicroUsd >= model.dayCapMicroUsd) return model;
      // Only a `candidate` is offered to the gate, as the lander's own rule.
      const thread = model.threads.get(key(action.target, action.issue));
      if (thread === undefined || thread.target !== action.target) return model;
      if (thread.state !== "candidate") return model;
      const done = land(thread, now, action.head);
      if (!done.ok) return model;
      next.threads.set(key(thread.target, thread.issue), { ...done.thread, candidate: done.thread.candidate });
      next.main = action.head;
      // The lander records the try against the `main` it was offered on, as
      // `src/land.ts` does. The model writes it landed; a refusal leaves the
      // candidate where it was and is written by the test that makes one.
      next.lands.push({ base: model.main, branch: action.branch, head: action.head, landed: true });
      return next;
    }
    case "park": {
      const thread = model.threads.get(key(action.target, action.issue));
      if (thread === undefined) return model;
      const parked = park(thread, now, action.reason);
      if (!parked.ok) return model;
      next.threads.set(key(thread.target, thread.issue), parked.thread);
      return next;
    }
    case "remove-worktree": {
      next.worktrees.delete(action.path);
      return next;
    }
    case "notify": {
      return next;
    }
  }
}

/** The job a thread's attempts name that has no terminal state. */
function liveJob(thread: Thread, model: Model): Job | undefined {
  for (const id of thread.attempts) {
    const found = model.jobs.get(id);
    if (found !== undefined && !isTerminal(found.state)) return found;
  }
  return undefined;
}

/** Every action `decide` returns, applied in order, over and over until none. */
export function settle(model: Model, now: number, passes = 6): Model {
  let current = model;
  for (let pass = 0; pass < passes; pass += 1) {
    const actions = decide(viewOf(current), now);
    if (actions.length === 0) return current;
    for (const action of actions) current = apply(current, action, now);
  }
  return current;
}

function job(id: string, repo: string, createdAt: number): Job {
  return {
    id,
    source: "test",
    repo,
    base: "main",
    task: "task.md",
    inputCommit: null,
    model: null,
    candidate: null,
    agent: "worker",
    priority: 0,
    attempts: 0,
    maxAttempts: 2,
    fence: 0,
    state: "queued",
    createdAt,
    updatedAt: createdAt,
  };
}

function must(result: ThreadResult): Thread {
  if (!result.ok) throw new Error(result.message);
  return result.thread;
}

/** A thread in one of the states a thread may hold in a view. */
function threadIn(
  issue: string,
  state: ThreadState,
  inputCommit = COMMIT,
  budgets: { budgetMicroUsd?: number; budgetAttempts?: number; spentMicroUsd?: number } = {},
): Thread {
  const opened = must(open({
    target: TARGET,
    issue,
    inputCommit,
    model: MODEL,
    budgetMicroUsd: budgets.budgetMicroUsd ?? 5_000_000,
    budgetAttempts: budgets.budgetAttempts ?? 2,
    state: state === "waiting" || state === "parked" ? state : "ready",
    ...(state === "parked" ? { reason: "the owner parked it" } : {}),
    createdAt: START_AT,
  }));
  // Spend is reported by a result, so the model writes it the way `charge`
  // does: a total that never falls, never above the budget.
  const spent = { ...opened, spentMicroUsd: budgets.spentMicroUsd ?? 0 };
  if (spent.spentMicroUsd > spent.budgetMicroUsd) {
    throw new Error(`${issue} cannot have spent past its budget`);
  }
  if (state === "ready" || state === "waiting" || state === "parked") return spent;
  const running = must(start(spent, START_AT, `job-${issue}`));
  if (state === "running") return running;
  const candidate = must(
    succeed(running, START_AT + 1, { branch: `job/${issue}`, head: HEAD }),
  );
  if (state === "candidate") return candidate;
  return must(land(candidate, START_AT + 2, LANDED_AT));
}

/** An approved issue, from `commit`, blocked by nobody. */
function approved(
  issue: string,
  overrides: Partial<View["approved"][number]> = {},
): View["approved"][number] {
  return {
    id: issue,
    target: TARGET,
    task: `plan/issues/${issue}.md`,
    blockedBy: [],
    priority: 0,
    commit: COMMIT,
    model: MODEL,
    ...overrides,
  };
}

/**
 * Put a thread in the model with the job its live attempt names, so the view
 * holds both sides of the attempt.
 */
function putThread(model: Model, thread: Thread, jobState: Job["state"] = "queued"): void {
  model.threads.set(key(thread.target, thread.issue), thread);
  for (const id of thread.attempts) {
    // A candidate's run went green; anything else follows the caller.
    model.jobs.set(id, { ...job(id, TARGET, START_AT), state: thread.state === "candidate" ? "succeeded" : jobState });
    model.jobIssue.set(id, thread.issue);
  }
}

/** A model holding one approved issue and one thread in the given state. */
function modelWith(
  state: ThreadState,
  overrides: Partial<View["approved"][number]> = {},
  budgets: { spent?: number; budgetMicroUsd?: number } = {},
): Model {
  const model = emptyModel();
  model.approved.set("i1", approved("i1", overrides));
  // The thread runs from the commit it was opened at; the issue's own commit
  // is the override, so a moved issue is a thread that stayed behind.
  putThread(model, threadIn("i1", state, COMMIT, {
    spentMicroUsd: budgets.spent ?? 0,
    budgetMicroUsd: budgets.budgetMicroUsd ?? 5_000_000,
  }));
  return model;
}

/* ------------------------------------------------------------------ *
 * The view, generated. One arbitrary per store, so a failure shrinks to the
 * smallest set of rows that reproduces it.
 * ------------------------------------------------------------------ */

const IDS = ["i1", "i2", "i3"] as const;

function modelArbitrary(): fc.Arbitrary<Model> {
  const issueId = fc.constantFrom(...IDS);
  return fc
    .record({
      issues: fc.uniqueArray(
        fc.record({
          id: issueId,
          commit: fc.constantFrom(COMMIT, MOVED),
          blockedBy: fc.uniqueArray(issueId, { maxLength: 2 }),
        }),
        { maxLength: 3, selector: (issue) => issue.id },
      ),
      threads: fc.uniqueArray(
        fc.record({
          id: issueId,
          state: fc.nat({ max: 5 }),
          commit: fc.constantFrom(COMMIT, MOVED),
          // A thread that reached its spend or its attempts is what the
          // budget signal reads, so the generator writes both.
          budgetMicroUsd: fc.constantFrom(1, 5_000_000),
          spentMicroUsd: fc.constantFrom(0, 1, 5_000_000),
        }),
        { maxLength: 3, selector: (thread) => thread.id },
      ),
      jobState: fc.constantFrom<Job["state"]>("queued", "leased", "running", "succeeded", "failed", "cancelled", "lost"),
      // The lander's record is what says a land was tried, so the generator
      // writes tries against the two `main` commits a view may have.
      lands: fc.array(
        fc.record({
          base: fc.constantFrom(HEAD, LANDED_AT),
          branch: fc.constantFrom(...IDS.map((id) => `job/${id}`)),
          head: fc.constantFrom(HEAD, LANDED_AT),
          landed: fc.boolean(),
        }),
        { maxLength: 3 },
      ),
      // A worktree a run left behind, on a job the model's threads name.
      worktrees: fc.array(fc.constantFrom(...IDS), { maxLength: 3 }),
      main: fc.constantFrom(HEAD, LANDED_AT),
      spentTodayMicroUsd: fc.nat({ max: 100_000_000 }),
      dayCapMicroUsd: fc.nat({ max: 100_000_000 }),
      models: fc.subarray([MODEL, "another-model"]),
    })
    .map(({ issues, threads, jobState, lands, worktrees, main, spentTodayMicroUsd, dayCapMicroUsd, models }) => {
      const model: Model = { ...emptyModel(), main, spentTodayMicroUsd, dayCapMicroUsd, models };
      model.lands.push(...lands);
      for (const issue of issues) {
        model.approved.set(issue.id, approved(issue.id, { commit: issue.commit, blockedBy: issue.blockedBy }));
      }
      for (const thread of threads) {
        const budgetMicroUsd = thread.budgetMicroUsd;
        // Spend never sits above the budget: a thread is opened at 0 and
        // charged up to it, so a generated thread respects that too.
        const spentMicroUsd = Math.min(thread.spentMicroUsd, budgetMicroUsd);
        putThread(
          model,
          threadIn(thread.id, THREAD_STATES[thread.state] ?? "ready", thread.commit, {
            budgetMicroUsd,
            spentMicroUsd,
          }),
          jobState,
        );
      }
      // A worktree is named by the job of a thread's attempt, and only a
      // thread that ran has one; `putThread` wrote those jobs above.
      for (const id of worktrees) {
        for (const thread of model.threads.values()) {
          if (thread.issue !== id || thread.attempts.length === 0) continue;
          const job = thread.attempts.at(-1);
          if (job !== undefined) model.worktrees.set(`var/worktrees/${job}`, job);
        }
      }
      return model;
    });
}

/* ------------------------------------------------------------------ *
 * The shape.
 * ------------------------------------------------------------------ */

test("the eight action kinds are the eight names, and only these", () => {
  assert.deepEqual(
    [...ACTION_KINDS].sort(),
    [
      "cancel",
      "enqueue",
      "land",
      "notify",
      "open-thread",
      "park",
      "reap",
      "remove-worktree",
    ],
  );
});

test("an empty view gives no action", () => {
  assert.deepEqual(decide(viewOf(emptyModel()), START_AT), []);
});

test("a view is read as it is, and the same view gives one answer", () => {
  const model = modelWith("ready");
  const view = viewOf(model);
  assert.deepEqual(decide(view, START_AT), decide(view, START_AT));
  assert.deepEqual(decide(view, START_AT + 1), decide(view, START_AT));
  // A second view built from the same stores is the same view.
  assert.deepEqual(viewOf(model), view);
  assert.deepEqual(decide(viewOf(model), START_AT), decide(view, START_AT));
});

/** An action that names an issue; `reap` names only its job. */
function namesIssue(action: Action): action is Extract<Action, { issue: string }> {
  return action.kind !== "reap";
}

/** The actions `decide` gives about one issue. */
function about(model: Model, issue: string): Action[] {
  return decide(viewOf(model), START_AT).filter(
    (action) => namesIssue(action) && action.issue === issue,
  );
}

/* ------------------------------------------------------------------ *
 * Intent: an approved issue with no thread opens one.
 * ------------------------------------------------------------------ */

test("an approved issue with no thread gives open-thread", () => {
  const model = emptyModel();
  model.approved.set("i1", approved("i1"));
  assert.deepEqual(decide(viewOf(model), START_AT), [
    {
      kind: "open-thread",
      target: TARGET,
      issue: "i1",
      inputCommit: COMMIT,
      model: MODEL,
      reason: "i1 is approved on loom and has no thread",
    },
  ]);
});

test("open-thread names the commit the issue file was approved at", () => {
  const model = emptyModel();
  model.approved.set("i1", approved("i1", { commit: MOVED }));
  const actions = decide(viewOf(model), START_AT);
  assert.equal(actions.length, 1);
  assert.equal(actions[0]?.kind, "open-thread");
  assert.equal(actions[0]?.kind === "open-thread" && actions[0].inputCommit, MOVED);
});

test("an issue with a thread gives no second open-thread", () => {
  for (const state of THREAD_STATES) {
    const model = modelWith(state);
    assert.deepEqual(
      decide(viewOf(model), START_AT).filter((action) => action.kind === "open-thread"),
      [],
      `${state} opened the thread twice`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * Value: a thread whose blockers landed is enqueued, when none is live.
 * ------------------------------------------------------------------ */

test("a ready thread whose blockers have all landed gives enqueue", () => {
  const model = modelWith("ready");
  assert.deepEqual(decide(viewOf(model), START_AT), [
    {
      kind: "enqueue",
      target: TARGET,
      issue: "i1",
      job: "i1-1",
      model: MODEL,
      reason: "i1 is ready on loom and no attempt is live",
    },
  ]);
});

test("a ready thread with no live attempt whose two blockers landed gives enqueue", () => {
  const model = emptyModel();
  model.approved.set("i1", approved("i1"));
  model.approved.set("i2", approved("i2"));
  model.approved.set("i3", approved("i3", { blockedBy: ["i1", "i2"] }));
  putThread(model, threadIn("i1", "landed"));
  putThread(model, threadIn("i2", "landed"));
  putThread(model, threadIn("i3", "ready"));
  const actions = decide(viewOf(model), START_AT);
  assert.deepEqual(
    actions.map((action) => (namesIssue(action) ? `${action.kind}:${action.issue}` : action.kind)),
    ["enqueue:i3"],
  );
});

test("a thread with a blocker that has not landed gives no action", () => {
  for (const blockerState of THREAD_STATES.filter((state) => state !== "landed")) {
    const model = emptyModel();
    model.approved.set("i1", approved("i1"));
    model.approved.set("i2", approved("i2", { blockedBy: ["i1"] }));
    putThread(model, threadIn("i1", blockerState));
    putThread(model, threadIn("i2", "waiting"));
    assert.deepEqual(about(model, "i2"), [], `a ${blockerState} blocker moved i2`);

    // The same holds for a thread already made ready: the blockers decide.
    // The fixture's own `threadIn` turns every starting state into `ready`, so
    // the `waiting` copy is the thread as it stands and the case only names the
    // state it is about.
    putThread(model, threadIn("i2", "waiting"));
    putThread(model, { ...threadIn("i2", "waiting"), state: "ready" });
    assert.deepEqual(about(model, "i2"), [], `a ${blockerState} blocker moved a ready i2`);
  }
});

test("a thread whose live attempt is still out gives no enqueue", () => {
  const model = modelWith("running");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "leased" });
  assert.deepEqual(decide(viewOf(model), START_AT), []);
});

test("a candidate waits on the gate, so it gives no enqueue", () => {
  const model = modelWith("candidate");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "succeeded" });
  assert.deepEqual(decide(viewOf(model), START_AT), []);
});

/* ------------------------------------------------------------------ *
 * Intent again: the issue file moved.
 * ------------------------------------------------------------------ */

test("an issue file whose commit differs cancels the live attempt, then enqueues from the new commit", () => {
  const model = modelWith("running", { commit: MOVED });
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "running" });
  const actions = decide(viewOf(model), START_AT);
  assert.deepEqual(actions.map((action) => action.kind), ["cancel", "enqueue"]);
  const [cancel, enqueue] = actions;
  assert.equal(cancel?.kind === "cancel" && cancel.job, "job-i1");
  assert.equal(enqueue?.kind === "enqueue" && enqueue.issue, "i1");
  assert.equal(enqueue?.kind === "enqueue" && enqueue.job, "i1-2");
});

test("a moved issue with no live attempt gives enqueue and no cancel", () => {
  const model = modelWith("ready", { commit: MOVED });
  const actions = decide(viewOf(model), START_AT);
  assert.deepEqual(actions.map((action) => action.kind), ["enqueue"]);
  assert.equal(actions[0]?.kind === "enqueue" && actions[0].job, "i1-1");
});

/* ------------------------------------------------------------------ *
 * Invariant 1: a thread never has two live attempts.
 * ------------------------------------------------------------------ */

/** The issues with more than one live attempt, which is never legal. */
function doubled(model: Model): string[] {
  return [...model.threads.values()]
    .filter((thread) => {
      const live = thread.attempts.filter((id) => {
        const found = model.jobs.get(id);
        return found !== undefined && !isTerminal(found.state);
      });
      return live.length > 1;
    })
    .map((thread) => thread.issue);
}

test("a thread never has two live attempts", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      const settled = settle(model, START_AT);
      assert.deepEqual(doubled(settled), [], `two live attempts after ${JSON.stringify(doubled(settled))}`);
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

test("one round of actions leaves no thread with two live attempts", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      let current = model;
      for (const action of decide(viewOf(model), START_AT)) current = apply(current, action, START_AT);
      assert.deepEqual(doubled(current), []);
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

/* ------------------------------------------------------------------ *
 * Invariant 2: no enqueue without an approved issue.
 * ------------------------------------------------------------------ */

test("no enqueue names an issue that is not approved", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      const approvedIds = new Set(model.approved.keys());
      for (const action of decide(viewOf(model), START_AT)) {
        if (action.kind !== "open-thread" && action.kind !== "enqueue") continue;
        assert.ok(approvedIds.has(action.issue), `${action.kind} for unapproved ${action.issue}`);
      }
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

/* ------------------------------------------------------------------ *
 * Budget: a thread that reached its spend or its attempts is parked.
 * ------------------------------------------------------------------ */

test("a thread that spent its whole budget gives park, with the number", () => {
  const model = modelWith("ready", {}, { spent: 5_000_000 });
  assert.deepEqual(decide(viewOf(model), START_AT), [
    {
      kind: "park",
      target: TARGET,
      issue: "i1",
      reason: "i1 spent 5000000 of 5000000 micro-USD",
    },
  ]);
});

test("a thread that used its whole attempts budget gives park, with the number", () => {
  // Two attempts allowed, one run and one cancelled: no live attempt, and no
  // attempt left to start.
  const model = emptyModel();
  model.approved.set("i1", approved("i1"));
  const opened = must(open({
    target: TARGET,
    issue: "i1",
    inputCommit: COMMIT,
    model: MODEL,
    budgetMicroUsd: 5_000_000,
    budgetAttempts: 1,
    state: "ready",
    createdAt: START_AT,
  }));
  const running = must(start(opened, START_AT, "i1-1"));
  model.threads.set(key(TARGET, "i1"), must(fail(running, START_AT + 1, "the run was stopped")));
  model.jobs.set("i1-1", { ...job("i1-1", TARGET, START_AT), state: "failed" });
  assert.deepEqual(decide(viewOf(model), START_AT), [
    { kind: "park", target: TARGET, issue: "i1", reason: "i1 used 1 of 1 attempts" },
  ]);
});

test("a thread under its budget is not parked", () => {
  const model = modelWith("ready", {}, { spent: 4_999_999 });
  assert.deepEqual(decide(viewOf(model), START_AT).map((action) => action.kind), ["enqueue"]);
});

/* ------------------------------------------------------------------ *
 * Cost: no enqueue at the day's cap, and no model outside the list.
 * ------------------------------------------------------------------ */

test("no enqueue is given once the day's spend reached the cap", () => {
  for (const spent of [50_000_000, 50_000_001]) {
    const model = modelWith("ready");
    model.spentTodayMicroUsd = spent;
    model.dayCapMicroUsd = 50_000_000;
    assert.deepEqual(decide(viewOf(model), START_AT), [], `spent ${spent}`);
  }

  // The cap bites on a moved issue too: the cancel still happens, the next
  // attempt does not start.
  const moved = modelWith("running", { commit: MOVED });
  moved.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "running" });
  moved.spentTodayMicroUsd = moved.dayCapMicroUsd;
  assert.deepEqual(decide(viewOf(moved), START_AT).map((action) => action.kind), ["cancel"]);
});

test("a day under its cap still gives enqueue", () => {
  const model = modelWith("ready");
  model.spentTodayMicroUsd = model.dayCapMicroUsd - 1;
  assert.deepEqual(decide(viewOf(model), START_AT).map((action) => action.kind), ["enqueue"]);
});

test("an enqueue never names a model outside the allowed list", () => {
  const model = modelWith("ready");
  model.models = ["another-model"];
  assert.deepEqual(decide(viewOf(model), START_AT), []);

  // An empty list allows nothing.
  model.models = [];
  assert.deepEqual(decide(viewOf(model), START_AT), []);

  // The allowed model is the one the thread names, so it is enqueued.
  model.models = [MODEL];
  assert.deepEqual(decide(viewOf(model), START_AT).map((action) => action.kind), ["enqueue"]);
});

/* ------------------------------------------------------------------ *
 * Liveness: a lease past its deadline is reaped.
 * ------------------------------------------------------------------ */

/** A lease on `jobId`, held by one worker until `until`. */
function lease(jobId: string, until: number): Lease {
  return { jobId, worker: "a-worker", fence: 0, until, repo: TARGET };
}

test("a lease past its deadline gives reap", () => {
  const model = modelWith("running");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "leased" });
  model.leases.set("job-i1", lease("job-i1", START_AT - 1));
  const actions = decide(viewOf(model), START_AT).filter((action) => action.kind === "reap");
  assert.deepEqual(actions, [
    {
      kind: "reap",
      job: "job-i1",
      reason: `job-i1 held by a-worker was not held by ${START_AT - 1}`,
    },
  ]);
});

test("a lease at its deadline is reaped, and one before it is not", () => {
  const model = modelWith("running");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "leased" });
  model.leases.set("job-i1", lease("job-i1", START_AT));
  assert.deepEqual(decide(viewOf(model), START_AT).map((action) => action.kind), ["reap"]);

  model.leases.set("job-i1", lease("job-i1", START_AT + 1));
  assert.deepEqual(decide(viewOf(model), START_AT).filter((action) => action.kind === "reap"), []);
});

test("a lease on a job that already ended is not reaped", () => {
  const model = modelWith("candidate");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "succeeded" });
  model.leases.set("job-i1", lease("job-i1", START_AT - 1));
  assert.deepEqual(decide(viewOf(model), START_AT).filter((action) => action.kind === "reap"), []);
});

/* ------------------------------------------------------------------ *
 * Runner: a run that failed for a reason no attempt settles is parked.
 * ------------------------------------------------------------------ */

/** A thread whose one attempt ended `failed`, with the reason the result wrote. */
function failedRun(reason: string): Model {
  const model = emptyModel();
  model.approved.set("i1", approved("i1"));
  const opened = must(open({
    target: TARGET,
    issue: "i1",
    inputCommit: COMMIT,
    model: MODEL,
    budgetMicroUsd: 5_000_000,
    budgetAttempts: 2,
    state: "ready",
    createdAt: START_AT,
  }));
  const running = must(start(opened, START_AT, "i1-1"));
  model.threads.set(key(TARGET, "i1"), must(fail(running, START_AT + 1, reason)));
  model.jobs.set("i1-1", { ...job("i1-1", TARGET, START_AT), state: "failed" });
  return model;
}

test("an attempt that failed for configuration or over-budget gives park, and no retry", () => {
  for (const reason of ["configuration", "over-budget"]) {
    const actions = decide(viewOf(failedRun(reason)), START_AT);
    assert.deepEqual(actions, [
      {
        kind: "park",
        target: TARGET,
        issue: "i1",
        reason: `i1 failed with the reason ${reason}; no retry settles it`,
      },
    ], `${reason} did not park i1`);
  }
});

test("an attempt that failed for any other reason is retried, not parked", () => {
  const actions = decide(viewOf(failedRun("the run was stopped")), START_AT);
  assert.deepEqual(actions.map((action) => action.kind), ["enqueue"]);
});

/* ------------------------------------------------------------------ *
 * Gate: a land the gate refused for the candidate's own account is retried.
 * ------------------------------------------------------------------ */

/**
 * A thread whose live attempt ended `succeeded` and whose candidate the gate
 * refused, in the state the loaders leave it in: a `candidate` that names the
 * head the gate tried and carries the gate's refusal as its reason.
 */
function refusedLand(reason: string): Model {
  return refusedCandidate(HEAD, reason);
}

/** The same, with the candidate's own head given, so a refusal about one head is told apart. */
function refusedCandidate(head: string, reason: string): Model {
  const model = emptyModel();
  model.approved.set("i1", approved("i1"));
  const opened = must(open({
    target: TARGET,
    issue: "i1",
    inputCommit: COMMIT,
    model: MODEL,
    budgetMicroUsd: 5_000_000,
    budgetAttempts: 2,
    state: "ready",
    createdAt: START_AT,
  }));
  const running = must(start(opened, START_AT, "i1-1"));
  const candidate = must(succeed(running, START_AT + 1, { branch: "job/i1", head }));
  model.threads.set(key(TARGET, "i1"), { ...candidate, reason });
  model.jobs.set("i1-1", { ...job("i1-1", TARGET, START_AT), state: "succeeded" });
  return model;
}

test("a land refused for checks-failed or policy enqueues the next attempt, carrying the refusal", () => {
  for (const reason of ["checks-failed", "policy"]) {
    assert.deepEqual(decide(viewOf(refusedLand(reason)), START_AT), [
      {
        kind: "enqueue",
        target: TARGET,
        issue: "i1",
        job: "i1-2",
        model: MODEL,
        reason: `i1 was refused by the gate for ${reason}; run its next attempt`,
      },
    ], `${reason} did not enqueue the next attempt`);
  }
});

test("a land refused for a conflict enqueues the next attempt, naming the files", () => {
  const reason =
    "merging main into job/i1 conflicts in: AGENTS.md, LANES.md";
  assert.deepEqual(decide(viewOf(refusedLand(reason)), START_AT), [
    {
      kind: "enqueue",
      target: TARGET,
      issue: "i1",
      job: "i1-2",
      model: MODEL,
      // The files are the refusal's own, named as the lander named them.
      reason: `i1 was refused by the gate for a conflict in AGENTS.md, LANES.md; run its next attempt`,
    },
  ]);
});

/* ------------------------------------------------------------------ *
 * Evidence: a green run that names no candidate parks its thread.
 * ------------------------------------------------------------------ */

test("an attempt that ended succeeded and names no candidate gives park", () => {
  const model = emptyModel();
  model.approved.set("i1", approved("i1"));
  const opened = must(open({
    target: TARGET,
    issue: "i1",
    inputCommit: COMMIT,
    model: MODEL,
    budgetMicroUsd: 5_000_000,
    budgetAttempts: 2,
    state: "ready",
    createdAt: START_AT,
  }));
  const running = must(start(opened, START_AT, "i1-1"));
  // The job went green, and no result moved the thread: it still runs, and
  // names no branch and head for a land to try.
  model.threads.set(key(TARGET, "i1"), running);
  model.jobs.set("i1-1", { ...job("i1-1", TARGET, START_AT), state: "succeeded" });
  assert.deepEqual(decide(viewOf(model), START_AT), [
    {
      kind: "park",
      target: TARGET,
      issue: "i1",
      reason: "i1 succeeded with no candidate; there is nothing for the gate to test",
    },
  ]);
});

/* ------------------------------------------------------------------ *
 * Invariant 3: a thread's attempts and spend never pass its budget.
 * ------------------------------------------------------------------ */

/** The threads whose attempts or spend are past their budget, which is never legal. */
function overspent(model: Model): string[] {
  return [...model.threads.values()]
    .filter(
      (thread) =>
        thread.attempts.length > thread.budgetAttempts ||
        thread.spentMicroUsd > thread.budgetMicroUsd,
    )
    .map((thread) => thread.issue);
}

test("a thread's attempts and spend never pass its budget", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      const settled = settle(model, START_AT);
      assert.deepEqual(overspent(settled), [], `past budget: ${overspent(settled).join(", ")}`);
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

/* ------------------------------------------------------------------ *
 * Invariant 4: no enqueue once the day's spend reached the cap.
 * ------------------------------------------------------------------ */

test("no enqueue is given at the day's cap, however the loop settles", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      // Every view the loop reaches from one at its cap, the first included:
      // nothing is started, so nothing may be enqueued.
      let current = model;
      for (let pass = 0; pass < 6; pass += 1) {
        if (current.spentTodayMicroUsd < current.dayCapMicroUsd) return;
        const actions = decide(viewOf(current), START_AT);
        for (const action of actions) {
          assert.notEqual(
            action.kind,
            "enqueue",
            `enqueue at ${current.spentTodayMicroUsd} of ${current.dayCapMicroUsd}`,
          );
        }
        for (const action of actions) current = apply(current, action, START_AT);
      }
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

test("every enqueue names an allowed model", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      for (const action of decide(viewOf(model), START_AT)) {
        if (action.kind !== "enqueue") continue;
        assert.ok(model.models.includes(action.model), `enqueue named ${action.model}`);
      }
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

/* ------------------------------------------------------------------ *
 * Canon: the oldest candidate the gate has not tried on this `main` lands.
 * ------------------------------------------------------------------ */

/** A candidate on `branch`, offered at `head`, as the loaders leave it. */
function offered(head: string, branch: string): Thread {
  return must(succeed(
    must(start(
      must(open({
        target: TARGET,
        issue: branch,
        inputCommit: COMMIT,
        model: MODEL,
        budgetMicroUsd: 5_000_000,
        budgetAttempts: 2,
        state: "ready",
        createdAt: START_AT,
      })),
      START_AT,
      `job-${branch}`,
    )),
    START_AT + 1,
    { branch: `job/${branch}`, head },
  ));
}

/** A model holding one approved issue per candidate, and the candidates. */
function candidates(...offers: Array<{ issue: string; head: string }>): Model {
  const model = emptyModel();
  // The candidates stand on a `main` none of their heads is, so each is a land
  // the gate has not tried yet.
  model.main = LANDED_AT;
  for (const offer of offers) {
    model.approved.set(offer.issue, approved(offer.issue));
    // A refused land leaves the thread a candidate with nothing live; one the
    // gate has not tried yet has its run behind it.
    putThread(model, offered(offer.head, offer.issue), "succeeded");
  }
  return model;
}

const OTHER = "e".repeat(40);

test("a candidate the gate has not tried on this main gives land", () => {
  const model = candidates({ issue: "i1", head: HEAD });
  assert.deepEqual(decide(viewOf(model), START_AT), [
    {
      kind: "land",
      target: TARGET,
      issue: "i1",
      branch: "job/i1",
      head: HEAD,
      reason: `i1 offers job/i1 at ${HEAD} on ${LANDED_AT}`,
    },
  ]);
});

test("one call gives at most one land, for the oldest candidate", () => {
  // The threads are given in id order, and i2 became a candidate first.
  const model = candidates({ issue: "i1", head: HEAD }, { issue: "i2", head: OTHER });
  const first = model.threads.get(key(TARGET, "i2"));
  if (first === undefined) throw new Error("i2 is not a thread");
  model.threads.set(key(TARGET, "i2"), { ...first, updatedAt: START_AT });
  const second = model.threads.get(key(TARGET, "i1"));
  if (second === undefined) throw new Error("i1 is not a thread");
  model.threads.set(key(TARGET, "i1"), { ...second, updatedAt: START_AT + 5 });

  const lands = decide(viewOf(model), START_AT).filter((action) => action.kind === "land");
  assert.deepEqual(
    lands.map((action) => (action.kind === "land" ? action.issue : action.kind)),
    ["i2"],
  );

  // The oldest lands, and on the `main` it left, the next call offers the
  // other one: one call is one land, however many candidates wait.
  const [firstLand] = lands;
  if (firstLand === undefined) throw new Error("no land was offered");
  const once = apply(model, firstLand, START_AT);
  assert.equal(once.main, OTHER);
  assert.equal(once.threads.get(key(TARGET, "i2"))?.state, "landed");
  assert.equal(once.threads.get(key(TARGET, "i1"))?.state, "candidate");
  const after = decide(viewOf(once), START_AT).filter((action) => action.kind === "land");
  assert.deepEqual(after.map((action) => action.kind === "land" && action.issue), ["i1"]);
});

test("a candidate whose head is already on main is not offered again", () => {
  const model = candidates({ issue: "i1", head: HEAD });
  model.main = HEAD;
  assert.deepEqual(decide(viewOf(model), START_AT).filter((action) => action.kind === "land"), []);
});

test("a candidate the gate refused on this main is not offered again", () => {
  const model = candidates({ issue: "i1", head: HEAD });
  model.lands.push({ base: model.main, branch: "job/i1", head: HEAD, landed: false });
  assert.deepEqual(decide(viewOf(model), START_AT).filter((action) => action.kind === "land"), []);
});

test("a candidate the gate refused on a moved main is offered again", () => {
  const model = candidates({ issue: "i1", head: HEAD });
  model.lands.push({ base: HEAD, branch: "job/i1", head: HEAD, landed: false });
  const lands = decide(viewOf(model), START_AT).filter((action) => action.kind === "land");
  assert.deepEqual(
    lands.map((action) => action.kind === "land" && action.head),
    [HEAD],
  );
});

/* ------------------------------------------------------------------ *
 * Done: a landed thread that still has a worktree gives remove-worktree.
 * ------------------------------------------------------------------ */

test("a landed thread that still has a worktree gives remove-worktree", () => {
  const model = modelWith("landed");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "succeeded" });
  model.worktrees.set("var/worktrees/job-i1", "job-i1");
  assert.deepEqual(decide(viewOf(model), START_AT), [
    {
      kind: "remove-worktree",
      target: TARGET,
      issue: "i1",
      job: "job-i1",
      path: "var/worktrees/job-i1",
      reason: `i1 landed at ${LANDED_AT} and its worktree is still there`,
    },
  ]);
});

test("a landed thread with no worktree gives nothing, and a worktree goes once", () => {
  const model = modelWith("landed");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "succeeded" });
  assert.deepEqual(decide(viewOf(model), START_AT), []);

  // A thread that has not landed keeps its worktree: a person may need it.
  const running = modelWith("running");
  running.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "running" });
  running.worktrees.set("var/worktrees/job-i1", "job-i1");
  assert.deepEqual(
    decide(viewOf(running), START_AT).filter((action) => action.kind === "remove-worktree"),
    [],
  );

  // Applied, the worktree is gone and the next call asks for nothing.
  model.worktrees.set("var/worktrees/job-i1", "job-i1");
  const settled = settle(model, START_AT);
  assert.deepEqual([...settled.worktrees.keys()], []);
  assert.deepEqual(
    decide(viewOf(settled), START_AT).filter((action) => action.kind === "remove-worktree"),
    [],
  );
});

/* ------------------------------------------------------------------ *
 * The owner: an issue that lost its approval is cancelled and parked.
 * ------------------------------------------------------------------ */

test("a thread whose issue lost its approval gives cancel and park, with that reason", () => {
  const model = modelWith("running");
  model.jobs.set("job-i1", { ...job("job-i1", TARGET, START_AT), state: "running" });
  model.approved.delete("i1");
  const reason = "i1 is no longer approved";
  assert.deepEqual(decide(viewOf(model), START_AT), [
    { kind: "cancel", target: TARGET, issue: "i1", job: "job-i1", reason },
    { kind: "park", target: TARGET, issue: "i1", reason },
  ]);
});

test("a thread with no live attempt whose issue lost its approval gives park alone", () => {
  for (const state of ["ready", "candidate"] as const) {
    const model = modelWith(state);
    model.approved.delete("i1");
    assert.deepEqual(
      decide(viewOf(model), START_AT).map((action) => action.kind),
      ["park"],
      `${state} was not parked`,
    );
  }

  // A landed thread is the record of a commit on `main`; nothing takes it back.
  const landed = modelWith("landed");
  landed.approved.delete("i1");
  assert.deepEqual(decide(viewOf(landed), START_AT), []);
});

test("an issue that lost its approval is not started, and its thread opens no work", () => {
  const model = modelWith("ready");
  model.approved.delete("i1");
  const kinds = decide(viewOf(model), START_AT).map((action) => action.kind);
  assert.ok(!kinds.includes("enqueue"), "an unapproved issue was enqueued");
  assert.ok(!kinds.includes("open-thread"), "an unapproved issue opened a thread");
});

/* ------------------------------------------------------------------ *
 * Invariant: an issue lands at most once.
 * ------------------------------------------------------------------ */

test("an issue lands at most once", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      // The tries are counted from an empty record, so a history the
      // generator wrote is not part of what the loop did.
      const once = settle({ ...model, lands: [] }, START_AT);
      const landed = once.lands.filter((land) => land.landed).map((land) => land.branch);
      assert.deepEqual(
        landed.filter((branch, at) => landed.indexOf(branch) !== at),
        [],
        `landed twice: ${landed.join(", ")}`,
      );

      // A thread that landed stays landed, and a landed thread is offered by
      // no further call: the candidate it names is on `main`, and the try is
      // in the record.
      const offered = decide(viewOf(once), START_AT).filter(
        (action) => action.kind === "land" && once.threads.get(key(action.target, action.issue))?.state === "landed",
      );
      assert.deepEqual(offered, []);
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

/* ------------------------------------------------------------------ *
 * A decision is a fixed point: applying what it returns leaves nothing for the
 * same cause.
 * ------------------------------------------------------------------ */

/**
 * The actions a view gives, with one exception the day's cap makes: a land
 * spends what the cap counts, so a view at its cap applies no land and offers
 * it again. That is the cap holding the land back until tomorrow, not an
 * action left for the same cause, and the cap is not this issue's signal.
 */
test("the actions a view gives leave no action behind", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      const settled = settle(model, START_AT);
      const capped = settled.spentTodayMicroUsd >= settled.dayCapMicroUsd;
      const left = decide(viewOf(settled), START_AT).filter(
        (action) => !(capped && action.kind === "land"),
      );
      assert.deepEqual(left, []);
    }),
    { numRuns: RUNS, seed: SEED },
  );
});
