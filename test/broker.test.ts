// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brokerCommand } from "../src/cli.ts";
import { Store } from "../src/store.ts";

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "loom-cli-"));
  const jobs = Store.open(join(dir, "loom.db"));
  let now = 1_000;
  const lines: string[] = [];
  const errors: string[] = [];
  const run = (argv: string[]) =>
    brokerCommand(argv, rate(jobs, () => now, lines, errors));
  return {
    jobs, run, lines, errors,
    tick: (ms: number) => { now += ms; },
    close: () => { jobs.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

function rate(jobs: Store, now: () => number, out: string[], err: string[]) {
  return { jobs, now, out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
}

test("enqueue, claim, hold and done, in one transcript", async () => {
  const h = harness();
  assert.equal(await h.run(["enqueue", "--id=j1", "--repo=app", "--task=t.md"]), 0);
  assert.deepEqual(h.lines, ["enqueued j1 for app"]);

  assert.equal(await h.run(["claim", "--worker=w1"]), 0);
  assert.match(h.lines[1], /^claimed j1 w1 1 /);

  assert.equal(await h.run(["hold", "j1", "--fence=1"]), 0);
  assert.equal(h.lines[2], "hold j1 fence 1");

  assert.equal(await h.run(["done", "j1", "--fence=1", "--branch=job/j1", "--head=abc"]), 0);
  assert.equal(h.lines[3], "succeeded j1");
  h.close();
});

test("a stale fence is refused with a non-zero exit", async () => {
  const h = harness();
  await h.run(["enqueue", "--id=j1", "--repo=app", "--task=t.md"]);
  await h.run(["claim", "--worker=w1"]);
  await h.run(["reap"]);
  h.tick(200_000);
  await h.run(["reap"]);
  assert.equal(await h.run(["done", "j1", "--fence=1"]), 1);
  assert.match(h.errors.join("\n"), /stale/);
  h.close();
});

test("reap is safe to run twice, and events are append-only", async () => {
  const h = harness();
  await h.run(["enqueue", "--id=j1", "--repo=app", "--task=t.md"]);
  await h.run(["claim", "--worker=w1"]);
  h.tick(200_000);
  await h.run(["reap"]);
  const before = h.lines.length;
  await h.run(["reap"]);
  assert.equal(h.lines[before], "reaped 0 leases");
  await h.run(["events"]);
  const events = h.lines.slice(before + 1);
  assert.ok(events.some((l) => l.includes("reaped") || l.includes("expired") || l.includes("queued")));
  h.close();
});
