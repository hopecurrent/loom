// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { ACTION_KINDS, THREAD_STATES, decide, land, open, start, succeed } from "../src/core/index.ts";
import type { Action, Thread, ThreadInput, ThreadResult, ThreadState, View } from "../src/core/index.ts";
import type { Job, Lease } from "../src/core/index.ts";

/**
 * `decide` answers the canonization loop's signals from one view. Today it
 * answers none, so these tests are about the shape: the view and the action
 * types, the function as a pure function of `(view, now)`, and the small model
 * of the stores that 0057 to 0061 reuse.
 *
 * The model is a plain map of the four stores a view is read from, plus
 * `apply`, which writes one action into the map and returns the view the stores
 * now produce. A property generates a map, applies what `decide` returns, and
 * calls `decide` again on the result.
 */

const START_AT = Date.UTC(2026, 11, 3, 10, 0, 0);

/** The runs and the seed a failure reproduces with. */
const RUNS = 200;
const SEED = 20_261_203;

const MODEL = "a-model";

/** The stores a view is read from, as the model keeps them. */
export interface Model {
  approved: Map<string, View["approved"][number]>;
  threads: Map<string, Thread>;
  jobs: Map<string, Job>;
  leases: Map<string, Lease>;
  worktrees: Map<string, string>;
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
    leases: new Map(),
    worktrees: new Map(),
    main: "m".repeat(40),
    spentTodayMicroUsd: 0,
    dayCapMicroUsd: 50_000_000,
    models: [MODEL],
  };
}

/** The view the stores produce. Sorted, so the same model gives one view. */
export function viewOf(model: Model): View {
  const byKey = <T extends { id: string }>(rows: Iterable<T>): T[] =>
    [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    approved: [...model.approved.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    threads: [...model.threads.values()].sort((a, b) =>
      a.target !== b.target
        ? a.target < b.target ? -1 : 1
        : a.issue < b.issue ? -1 : a.issue > b.issue ? 1 : 0,
    ),
    jobs: byKey(model.jobs.values()),
    leases: [...model.leases.values()].sort((a, b) => (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0)),
    main: model.main,
    spentTodayMicroUsd: model.spentTodayMicroUsd,
    dayCapMicroUsd: model.dayCapMicroUsd,
    models: model.models,
    worktrees: [...model.worktrees.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, job]) => ({ job, path })),
  };
}

function key(target: string, issue: string): string {
  return `${target}\u0000${issue}`;
}

function threadOf(model: Model, target: string, issue: string): Thread | undefined {
  return model.threads.get(key(target, issue));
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
    leases: new Map(model.leases),
    worktrees: new Map(model.worktrees),
  };
  switch (action.kind) {
    case "open-thread": {
      const issue = model.approved.get(action.issue);
      if (issue === undefined) return model;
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
      const thread = threadOf(model, action.target, action.issue);
      if (thread === undefined) return model;
      const started = start(thread, now, action.job, action.model);
      if (!started.ok) return model;
      next.threads.set(key(action.target, action.issue), started.thread);
      next.jobs.set(action.job, job(action.job, action.target, thread.createdAt));
      return next;
    }
    case "cancel": {
      next.jobs.delete(action.job);
      next.leases.delete(action.job);
      return next;
    }
    case "reap": {
      next.leases.delete(action.job);
      return next;
    }
    case "land": {
      const thread = threadOf(model, action.target, action.issue);
      if (thread === undefined) return model;
      const landed = succeed(thread, now, { branch: action.branch, head: action.head });
      if (!landed.ok) return model;
      next.threads.set(key(action.target, action.issue), landed.thread);
      next.main = action.head;
      return next;
    }
    case "park": {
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

/** Every action `decide` returns, applied in order, over and over until none. */
export function settle(model: Model, now: number, passes = 4): Model {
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
function threadIn(issue: string, state: ThreadState): Thread {
  const opened = must(open({
    target: "loom",
    issue,
    inputCommit: "a".repeat(40),
    model: MODEL,
    budgetMicroUsd: 5_000_000,
    budgetAttempts: 2,
    state: state === "waiting" || state === "parked" ? state : "ready",
    ...(state === "parked" ? { reason: "the owner parked it" } : {}),
    createdAt: START_AT,
  }));
  if (state === "ready" || state === "waiting" || state === "parked") return opened;
  const running = must(start(opened, START_AT, `job-${issue}`));
  if (state === "running") return running;
  const candidate = must(
    succeed(running, START_AT + 1, { branch: `job/${issue}`, head: "b".repeat(40) }),
  );
  if (state === "candidate") return candidate;
  return must(land(candidate, START_AT + 2, "c".repeat(40)));
}

/* ------------------------------------------------------------------ *
 * The view, generated. One arbitrary per store, so a failure shrinks to the
 * smallest set of rows that reproduces it.
 * ------------------------------------------------------------------ */

function approved(issue: string): View["approved"][number] {
  return { id: issue, task: `plan/issues/${issue}.md`, blockedBy: [], priority: 0, commit: "a".repeat(40) };
}

function modelArbitrary(): fc.Arbitrary<Model> {
  return fc
    .record({
      issueIds: fc.uniqueArray(fc.constantFrom("i1", "i2", "i3"), { maxLength: 3 }),
      threadKeys: fc.uniqueArray(fc.constantFrom("i1", "i2", "i3"), { maxLength: 3 }),
      threadState: fc.nat({ max: 5 }),
      jobIds: fc.uniqueArray(fc.constantFrom("j1", "j2", "j3"), { maxLength: 3 }),
      main: fc.constantFrom("m".repeat(40), "n".repeat(40)),
      spentTodayMicroUsd: fc.nat({ max: 100_000_000 }),
      dayCapMicroUsd: fc.nat({ max: 100_000_000 }),
      models: fc.subarray([MODEL, "another-model"]),
    })
    .map(({ issueIds, threadKeys, threadState, jobIds, main, spentTodayMicroUsd, dayCapMicroUsd, models }) => {
      const model = { ...emptyModel(), main, spentTodayMicroUsd, dayCapMicroUsd, models };
      for (const id of issueIds) model.approved.set(id, approved(id));
      for (const id of threadKeys) {
        model.threads.set(key("loom", id), threadIn(id, THREAD_STATES[threadState]));
      }
      for (const id of jobIds) model.jobs.set(id, job(id, "loom", START_AT));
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

test("an approved issue alone gives no action yet", () => {
  const model = emptyModel();
  model.approved.set("i1", approved("i1"));
  assert.deepEqual(decide(viewOf(model), START_AT), []);
});

test("a view is read as it is, and the same view gives one answer", () => {
  const model = emptyModel();
  const thread = threadIn("i1", "ready");
  model.threads.set(key("loom", "i1"), thread);
  model.approved.set("i1", approved("i1"));
  const view = viewOf(model);
  assert.deepEqual(decide(view, START_AT), decide(view, START_AT));
  assert.deepEqual(decide(view, START_AT + 1), decide(view, START_AT));
});

test("an enqueued attempt and a candidate are both what the view holds", () => {
  const model = emptyModel();
  const started = start(threadIn("i1", "ready"), START_AT, "j1");
  if (!started.ok) throw new Error(started.message);
  const succeeded = succeed(started.thread, START_AT, { branch: "job/j1", head: "b".repeat(40) });
  if (!succeeded.ok) throw new Error(succeeded.message);
  model.threads.set(key("loom", "i1"), succeeded.thread);
  const view = viewOf(model);
  assert.equal(view.threads.length, 1);
  assert.equal(view.threads[0].state, "candidate");
  assert.deepEqual(view.threads[0].attempts, ["j1"]);
});

/* ------------------------------------------------------------------ *
 * Invariant 1: two calls with the same view return the same actions.
 * ------------------------------------------------------------------ */

test("the same view gives the same actions", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      const view = viewOf(model);
      assert.deepEqual(decide(view, START_AT), decide(view, START_AT));
      // A second view built from the same stores is the same view.
      assert.deepEqual(viewOf(model), view);
      assert.deepEqual(decide(viewOf(model), START_AT), decide(view, START_AT));
    }),
    { numRuns: RUNS, seed: SEED },
  );
});

test("the actions a view gives leave no action behind", () => {
  fc.assert(
    fc.property(modelArbitrary(), (model) => {
      const actions = decide(viewOf(model), START_AT);
      let current = model;
      for (const action of actions) current = apply(current, action, START_AT);
      assert.deepEqual(decide(viewOf(current), START_AT), []);
    }),
    { numRuns: RUNS, seed: SEED },
  );
});
