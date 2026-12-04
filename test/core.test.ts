// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_LIMITS,
  DEFAULT_MAX_ATTEMPTS,
  expired,
  fenceOk,
  hold,
  nextFence,
  nextStep,
  pick,
  reapable,
} from "../src/core/index.ts";
import type { Candidate, CandidateState, Job, Lease } from "../src/core/index.ts";

/**
 * The Rust tests in `crates/loom-core/src/lib.rs`, one for one: the same name,
 * the same assertion. The names are snake_case because they are the Rust names;
 * a rename here would break the port's own proof.
 */

function job(id: string, repo: string, priority: number, createdAt: number): Job {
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
    priority,
    attempts: 0,
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    fence: 0,
    state: "queued",
    createdAt,
    updatedAt: createdAt,
  };
}

function lease(jobId: string, repo: string, fence: number, until: number): Lease {
  return { jobId, worker: "w", fence, until, repo };
}

function candidate(state: CandidateState, testedOn?: string): Candidate {
  return {
    id: "c",
    job: "j",
    branch: "job/j",
    base: "base",
    head: "head",
    state,
    testedOn: testedOn ?? null,
    testedTree: null,
    landedCommit: null,
    reason: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

test("higher_priority_wins", () => {
  const jobs = [job("a", "r", 0, 10), job("b", "r", 5, 20)];
  const picked = pick(jobs, [], DEFAULT_LIMITS, 0);
  assert.ok(picked);
  assert.equal(picked.id, "b");
});

test("older_wins_a_tie", () => {
  const jobs = [job("a", "r", 0, 20), job("b", "r", 0, 10)];
  const picked = pick(jobs, [], DEFAULT_LIMITS, 0);
  assert.ok(picked);
  assert.equal(picked.id, "b");
});

test("a_repository_at_its_cap_is_skipped", () => {
  const jobs = [job("a", "busy", 9, 0), job("b", "calm", 0, 0)];
  const leases = [lease("x", "busy", 1, 100)];
  const limits = { maxPerRepo: 1 };
  const picked = pick(jobs, leases, limits, 0);
  assert.ok(picked);
  assert.equal(picked.id, "b");
});

test("an_expired_lease_does_not_hold_a_slot", () => {
  const jobs = [job("a", "busy", 0, 0)];
  const leases = [lease("x", "busy", 1, 50)];
  const limits = { maxPerRepo: 1 };
  assert.ok(pick(jobs, leases, limits, 50));
});

test("a_job_out_of_attempts_is_not_picked", () => {
  const exhausted = { ...job("a", "r", 9, 0), attempts: DEFAULT_MAX_ATTEMPTS };
  assert.equal(pick([exhausted], [], DEFAULT_LIMITS, 0), undefined);
});

test("expiry_is_inclusive_at_the_boundary", () => {
  const held = lease("a", "r", 1, 100);
  assert.equal(expired(held, 99), false);
  assert.equal(expired(held, 100), true);
});

test("the_fence_advances_and_stale_writes_are_refused", () => {
  const f = nextFence(4);
  assert.equal(f, 5);
  assert.equal(fenceOk(f, 5), true);
  assert.equal(fenceOk(f, 4), false);
});

test("a_queued_candidate_is_tested", () => {
  assert.equal(nextStep(candidate("queued"), "main"), "test");
});

test("a_green_candidate_on_the_current_main_lands", () => {
  assert.equal(nextStep(candidate("passed", "main"), "main"), "land");
});

test("a_green_candidate_is_retested_after_main_moves", () => {
  assert.equal(nextStep(candidate("passed", "old"), "new"), "test");
});

test("a_green_candidate_with_no_evidence_is_retested", () => {
  assert.equal(nextStep(candidate("passed"), "main"), "test");
});

test("terminal_candidates_are_left_alone", () => {
  for (const state of ["landed", "rejected"] as const) {
    assert.equal(nextStep(candidate(state, "main"), "main"), "wait");
  }
});

/**
 * A deterministic generator, so a failure is reproducible from the seed. The
 * property does not need a good distribution, only a varied one.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("no sequence of holds revives an expired lease", () => {
  const rand = mulberry32(0x0003);
  for (let round = 0; round < 200; round += 1) {
    const ttl = 1 + Math.floor(rand() * 100);
    let held = lease("a", "r", 1 + Math.floor(rand() * 10), Math.floor(rand() * 100));
    const grantedFence = held.fence;
    let now = 0;
    for (let step = 0; step < 50; step += 1) {
      now += Math.floor(rand() * (ttl + 10));
      const wasExpired = expired(held, now);
      const renewed = hold(held, now, ttl);
      if (wasExpired) {
        // At `until` and after it, custody is already someone else's to hand
        // on: the hold is refused, and no later one revives it.
        assert.equal(renewed, undefined);
      } else {
        assert.ok(renewed);
        assert.equal(renewed.until, now + ttl);
        assert.equal(renewed.fence, grantedFence);
        held = renewed;
      }
      // Whatever the sequence, the deadline itself is always too late.
      assert.equal(expired(held, held.until), true);
    }
  }
});

test("a reap takes back every expired lease and no live one", () => {
  const live = lease("a", "r", 1, 100);
  const dead = lease("b", "r", 1, 50);
  assert.deepEqual(reapable([live, dead], 60), [dead]);
});
