// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { DEFAULT_MAX_ATTEMPTS, DEFAULT_TTL_MS } from "../src/core/index.ts";
import type { Lease } from "../src/core/index.ts";
import { Store } from "../src/store.ts";
import type { JobInput } from "../src/store.ts";

/**
 * Every test here asks one question: who holds a job, and what may the holder
 * write. The clock is an argument, so expiry needs no sleep.
 */

const TTL = DEFAULT_TTL_MS;

function job(id: string, createdAt: number, extra: Partial<JobInput> = {}): JobInput {
  return {
    id,
    source: "test",
    repo: "app",
    base: "main",
    task: "task.md",
    agent: "worker",
    priority: 0,
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    createdAt,
    ...extra,
  };
}

async function withStore(
  fn: (store: Store, path: string) => Promise<void> | void,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "loom-store-"));
  const path = join(dir, "loom.db");
  const store = Store.open(path);
  try {
    await fn(store, path);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The persisted job, lease and event rows, as bytes a second connection sees. */
function rowBytes(path: string, id: string): string {
  const db = new DatabaseSync(path);
  try {
    return JSON.stringify({
      job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(id),
      lease: db.prepare("SELECT * FROM leases WHERE job_id = ?").get(id),
      events: db.prepare("SELECT * FROM events ORDER BY seq").all(),
    });
  } finally {
    db.close();
  }
}

test("enqueueing_the_same_id_twice_does_not_duplicate_work", async () => {
  await withStore(async (store) => {
    const first = await store.enqueue(job("j", 1));
    const second = await store.enqueue(job("j", 99, { repo: "other" }));
    assert.equal(first.id, "j");
    assert.equal(second.repo, "app", "the stored job is unchanged");
    assert.equal((await store.jobs()).length, 1);
    assert.deepEqual(
      (await store.events(0)).map((event) => event.kind),
      ["job.queued"],
      "a retried enqueue appends no second event",
    );
  });
});

test("the_oldest_queued_job_is_claimed_first", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j20", 20));
    await store.enqueue(job("j10", 10));

    const claimed = await store.claim("w1", TTL, 100);
    assert.ok(claimed);
    assert.equal(claimed.jobId, "j10");
    assert.equal(claimed.fence, 1);

    const stored = await store.job("j10");
    assert.equal(stored?.state, "leased");
    assert.equal(stored?.attempts, 1);
    assert.equal(stored?.fence, 1);
  });
});

test("higher_priority_wins_a_claim", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("calm", 10, { priority: 0 }));
    await store.enqueue(job("urgent", 20, { priority: 5 }));
    const claimed = await store.claim("w1", TTL, 100);
    assert.ok(claimed);
    assert.equal(claimed.jobId, "urgent");
  });
});

test("a_second_worker_gets_a_different_job", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    await store.enqueue(job("j20", 20));
    const first = await store.claim("w1", TTL, 100);
    const second = await store.claim("w2", TTL, 100);
    assert.ok(first);
    assert.ok(second);
    assert.notEqual(first.jobId, second.jobId);
  });
});

test("nothing_is_claimable_when_the_queue_is_empty", async () => {
  await withStore(async (store) => {
    assert.equal(await store.claim("w1", TTL, 100), null);
  });
});

test("a_live_lease_cannot_be_renewed_by_an_old_fence", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const claimed = await store.claim("w1", TTL, 100);
    assert.ok(claimed);

    assert.equal(await store.hold(claimed.jobId, claimed.fence, 110), true);
    assert.equal(
      await store.hold(claimed.jobId, 0, 110),
      false,
      "a fence that was never granted is refused",
    );
    assert.equal((await store.lease(claimed.jobId))?.fence, claimed.fence);
  });
});

test("a_hold_exactly_at_the_deadline_is_refused", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const claimed = await store.claim("w1", 10, 100);
    assert.ok(claimed);
    assert.equal(claimed.until, 110);

    assert.equal(await store.hold(claimed.jobId, claimed.fence, 110, 10), false);
    assert.equal((await store.lease(claimed.jobId))?.until, 110, "nothing moved");

    assert.equal(await store.hold(claimed.jobId, claimed.fence, 109, 10), true);
    assert.equal((await store.lease(claimed.jobId))?.until, 119);
  });
});

test("an_expired_lease_returns_the_job_and_advances_the_fence", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const claimed = await store.claim("w1", TTL, 100);
    assert.ok(claimed);

    assert.equal(await store.reap(99 + TTL), 0, "just before the deadline is live");
    assert.equal(await store.reap(100 + TTL), 1, "the deadline itself is expired");

    const stored = await store.job("j10");
    assert.equal(stored?.state, "queued");
    assert.equal(stored?.fence, claimed.fence + 1);
    assert.equal(await store.lease("j10"), undefined);
  });
});

test("a_worker_that_lost_its_lease_cannot_report_a_result", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const claimed = await store.claim("w1", TTL, 100);
    assert.ok(claimed);
    await store.reap(100 + TTL);

    // The zombie wakes up and reports with the fence it was given.
    assert.equal(
      await store.finish(claimed.jobId, claimed.fence, "succeeded", 100 + TTL + 1, { branch: "job/j10", head: "a".repeat(40) }),
      false,
    );
    assert.equal((await store.job("j10"))?.state, "queued");

    // The new holder can.
    const again = await store.claim("w2", TTL, 100 + TTL + 1);
    assert.ok(again);
    assert.equal(again.fence, claimed.fence + 2);
    assert.equal(
      await store.finish(again.jobId, again.fence, "succeeded", 100 + TTL + 2, { branch: "job/j10", head: "a".repeat(40) }),
      true,
    );
  });
});

test("a_stale_result_is_refused_and_the_row_is_byte_identical", async () => {
  await withStore(async (store, path) => {
    await store.enqueue(job("j10", 10));
    const first = await store.claim("w1", TTL, 100);
    assert.ok(first);
    await store.reap(100 + TTL);
    const second = await store.claim("w2", TTL, 100 + TTL + 1);
    assert.ok(second);
    assert.equal(second.fence, first.fence + 2);

    const before = rowBytes(path, "j10");
    assert.equal(
      await store.finish("j10", first.fence, "succeeded", 100 + TTL + 2, { branch: "job/j10", head: "a".repeat(40) }),
      false,
    );
    assert.equal(rowBytes(path, "j10"), before, "the stale result changed nothing");

    assert.equal((await store.job("j10"))?.state, "leased");
    assert.equal((await store.lease("j10"))?.fence, second.fence);
    assert.equal(
      (await store.events(0)).filter((event) => event.kind === "job.finished").length,
      0,
      "a refused write is not recorded as having happened",
    );
  });
});

test("a_job_out_of_attempts_is_lost_not_queued_again", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10, { maxAttempts: 1 }));
    await store.claim("w1", TTL, 100);
    await store.reap(100 + TTL);

    assert.equal((await store.job("j10"))?.state, "lost");
    assert.equal(await store.claim("w2", TTL, 100 + TTL), null);
  });
});

test("a_repository_cap_is_respected_across_workers", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    await store.enqueue(job("j20", 20));
    const limits = { maxPerRepo: 1 };
    assert.ok(await store.claim("w1", TTL, 100, limits));
    assert.equal(await store.claim("w2", TTL, 100, limits), null);
  });
});

test("finishing_a_job_releases_its_slot", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    await store.enqueue(job("j20", 20));
    const limits = { maxPerRepo: 1 };
    const first = await store.claim("w1", TTL, 100, limits);
    assert.ok(first);
    assert.equal(await store.finish(first.jobId, first.fence, "succeeded", 101, { branch: "job/j10", head: "a".repeat(40) }), true);
    assert.equal(await store.lease(first.jobId), undefined);
    assert.equal((await store.job(first.jobId))?.state, "succeeded");
    assert.ok(await store.claim("w2", TTL, 102, limits));
  });
});

test("the_event_log_records_each_change_of_custody_with_a_cursor", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const claimed = await store.claim("w1", TTL, 100);
    assert.ok(claimed);
    await store.reap(100 + TTL);

    const events = await store.events(0);
    assert.deepEqual(
      events.map((event) => event.kind),
      ["job.queued", "job.leased", "lease.lost"],
    );
    for (let i = 1; i < events.length; i += 1) {
      assert.ok(
        (events[i] as { seq: number }).seq > (events[i - 1] as { seq: number }).seq,
        "the sequence is strictly increasing",
      );
    }
    assert.equal((await store.events(1)).length, 2);
    assert.equal(claimed.fence, 1);
  });
});

test("a_transaction_that_throws_leaves_nothing_behind", async () => {
  await withStore(async (store) => {
    await assert.rejects(
      store.transaction(async (tx) => {
        await tx.enqueue(job("j10", 10));
        throw new Error("stop");
      }),
      /stop/,
    );
    assert.equal(await store.job("j10"), undefined);
    assert.deepEqual(await store.events(0), []);
  });
});

test("two_connections_cannot_both_take_the_same_job", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-store-race-"));
  const path = join(dir, "loom.db");
  const first = Store.open(path);
  const second = Store.open(path, { busyTimeoutMs: 50 });
  try {
    await first.enqueue(job("j10", 10));

    let held: Lease | null = null;
    let blockedWhileHeld = false;
    let duringRace: Lease | null = null;

    await first.transaction(async (tx) => {
      held = await tx.claim("w1", TTL, 100);
      assert.ok(held);
      try {
        duringRace = await second.claim("w2", TTL, 100);
      } catch (error) {
        blockedWhileHeld = /busy|locked/i.test(String(error));
      }
    });

    assert.ok(held);
    assert.equal(duringRace, null, "the second connection cannot also take it");
    assert.equal(blockedWhileHeld, true, "the second connection waits for the write lock");

    // After the first commit, the job is leased: there is nothing left to win.
    assert.equal(await second.claim("w2", TTL, 101), null);
    assert.equal((await first.leases()).length, 1);
    assert.equal((await first.job("j10"))?.state, "leased");
    assert.equal((await first.job("j10"))?.attempts, 1);
  } finally {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a_cancelled_job_is_never_claimed_again_and_neither_claim_nor_finish_accepts_it", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    await store.enqueue(job("j20", 20));

    const result = await store.cancel("j10", "the brief no longer matches the tree", 100);
    assert.equal(result.kind, "cancelled");
    const cancelled = await store.job("j10");
    assert.equal(cancelled?.state, "cancelled");
    assert.equal(cancelled?.fence, 1, "a cancel advances the fence");
    assert.equal(await store.lease("j10"), undefined);

    assert.equal(await store.hold("j10", 0, 101), false, "the old fence cannot hold it");
    assert.equal(await store.finish("j10", 0, "succeeded", 101, { branch: "job/j10", head: "a".repeat(40) }), false);

    // The oldest job is cancelled, so the next claim takes the other one.
    const claimed = await store.claim("w1", TTL, 102);
    assert.equal(claimed?.jobId, "j20", "no worker claims a cancelled job");
    assert.equal(await store.reap(102 + TTL), 1, "only the live lease is reaped");
    assert.equal((await store.job("j10"))?.state, "cancelled");

    const events = await store.events(0);
    assert.deepEqual(
      events.map((event) => event.kind),
      ["job.queued", "job.queued", "cancelled", "job.leased", "lease.lost"],
    );
    assert.equal(events[2]?.detail, "the brief no longer matches the tree");
  });
});

test("a_leased_job_cancelled_refuses_its_workers_hold_and_finish", async () => {
  await withStore(async (store) => {
    await store.enqueue(job("j10", 10));
    const lease = await store.claim("w1", TTL, 100);
    assert.ok(lease);

    const result = await store.cancel("j10", null, 150);
    assert.equal(result.kind, "cancelled");
    assert.equal(result.kind === "cancelled" ? result.leaseEnded : null, true);
    assert.equal(await store.lease("j10"), undefined, "the lease is gone");

    assert.equal(await store.hold("j10", lease.fence, 160), false, "hold is refused");
    assert.equal(await store.finish("j10", lease.fence, "succeeded", 160, { branch: "job/j10", head: "a".repeat(40) }), false, "finish is refused");
    const stored = await store.job("j10");
    assert.equal(stored?.state, "cancelled");
    assert.equal(stored?.fence, lease.fence + 1);
    assert.equal((await store.events(0)).at(-1)?.kind, "cancelled", "a refusal appends nothing");
  });
});

test("a_second_cancel_refuses_and_changes_no_row", async () => {
  await withStore(async (store, path) => {
    await store.enqueue(job("j10", 10));
    await store.claim("w1", TTL, 100);
    assert.equal((await store.cancel("j10", "first", 150)).kind, "cancelled");
    const before = rowBytes(path, "j10");

    const again = await store.cancel("j10", "second", 200);
    assert.equal(again.kind, "terminal");
    assert.equal(again.kind === "terminal" ? again.state : null, "cancelled");
    assert.equal(rowBytes(path, "j10"), before, "the row, the lease and the log are unchanged");

    const unknown = await store.cancel("nope", "third", 200);
    assert.equal(unknown.kind, "unknown");
    assert.equal(rowBytes(path, "j10"), before);
  });
});

test("a_finished_job_is_terminal_and_cannot_be_cancelled", async () => {
  await withStore(async (store, path) => {
    await store.enqueue(job("j10", 10));
    const lease = await store.claim("w1", TTL, 100);
    assert.ok(lease);
    assert.equal(await store.finish("j10", lease.fence, "succeeded", 150, { branch: "job/j10", head: "a".repeat(40) }), true);
    const before = rowBytes(path, "j10");

    const result = await store.cancel("j10", "too late", 200);
    assert.equal(result.kind, "terminal");
    assert.equal(result.kind === "terminal" ? result.state : null, "succeeded");
    assert.equal(rowBytes(path, "j10"), before);
  });
});
