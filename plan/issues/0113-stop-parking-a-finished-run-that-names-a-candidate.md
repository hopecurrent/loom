---
id: 0113-stop-parking-a-finished-run-that-names-a-candidate
blocked-by: [0112-queue-a-next-attempt-with-no-input-commit]
budget: 1
touches: [src/core/decide.ts, specs/01-jobs.md, test/decide-finished.test.ts]
brief: plan/issues/0113-stop-parking-a-finished-run-that-names-a-candidate.md
resolves: []
approved: 2026-12-05
size: S
---
# Stop parking a finished run that names a candidate

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

A scheduler pass that runs while a job finishes parks the issue with the reason `succeeded with no candidate`. The job did name its candidate, and the gate never tests that candidate.

Evidence, 2026-12-05, in the 0.1.1 install: the job `0105-write-a-whole-thread-to-the-store-1` has the state `succeeded` and names the branch `job/0105-write-a-whole-thread-to-the-store-1`. The pass parked the thread of that issue.

## Cause

One pass reads the jobs twice. `settleCandidates` in `src/tick.ts` reads them first and records the candidate of each finished job on its thread. `buildView` reads them again for `decide`. A job that finishes between the two reads is `succeeded` in the view, and its thread still names no candidate. `candidateActions` in `src/core/decide.ts` parks such a thread and does not read `job.candidate`.

## Seam

One condition in `candidateActions` in `src/core/decide.ts`. This issue leaves `src/tick.ts` unchanged. The next pass records the candidate through `settleCandidates`, which exists.

## What to build

Build exactly what this section lists. Use the names and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- `candidateActions` has a branch for a thread with the state `running` and `candidate === null`. In that branch, `job` is the job of the last attempt. The branch returns these actions:

| `job` | actions |
|---|---|
| `undefined` | none |
| a state other than `succeeded` | none |
| `succeeded`, and `job.candidate !== null` | none |
| `succeeded`, and `job.candidate === null` | the one `park` action that the branch returns today, with the same reason |

- The comment in that branch says that a job with a candidate waits for the next pass.
- Add the rule `JOB-finished-run-settles` to section 2.2 of `specs/01-jobs.md`, after `JOB-waiting-starts`. The rule has this text:

```markdown
**`JOB-finished-run-settles`.** A thread can be `running` and name no candidate
while the job of its last attempt is `succeeded`. When that job names a
candidate, the tick MUST give no action for the thread, and the next pass
records the candidate on the thread. The tick MUST park the thread only when
that job names no candidate.
```

## Definition of done

`./checks` exits 0. `test/decide-finished.test.ts` is the one test file for `JOB-finished-run-settles`. The file imports `decide` and the types `Job`, `Thread`, and `View` from `../src/core/index.ts`.

The file holds these values:

```ts
const COMMIT = "a".repeat(40);
const HEAD = "b".repeat(40);

const THREAD: Thread = {
  target: "app", issue: "i1", inputCommit: COMMIT, model: "m",
  budgetMicroUsd: 5_000_000, budgetAttempts: 2, state: "running", attempts: ["i1-1"],
  spentMicroUsd: 0, candidate: null, landedCommit: null, reason: null,
  createdAt: 1000, updatedAt: 2000,
};

const JOB: Job = {
  id: "i1-1", source: "test", repo: "app", base: "main", task: "plan/issues/i1.md",
  inputCommit: COMMIT, model: "m", candidate: null, agent: "worker", priority: 0,
  attempts: 1, maxAttempts: 2, fence: 1, state: "succeeded", createdAt: 1000, updatedAt: 2000,
};

function view(job: Job): View {
  return {
    approved: [{ id: "i1", target: "app", task: "plan/issues/i1.md", blockedBy: [], priority: 0, commit: COMMIT, model: "m" }],
    threads: [THREAD], jobs: [job], leases: [], main: HEAD,
    spentTodayMicroUsd: 0, dayCapMicroUsd: 50_000_000, models: ["m"],
  };
}
```

The test file has two cases:

1. `decide(view({ ...JOB, candidate: { branch: "job/i1-1", head: HEAD } }), 9000)` equals `[]` by `assert.deepEqual`. This case fails on the base, where the result is one `park` action.
2. `decide(view(JOB), 9000)` equals this list by `assert.deepEqual`:

```ts
[{
  kind: "park", target: "app", issue: "i1",
  reason: "i1 succeeded with no candidate; there is nothing for the gate to test",
}]
```

`test/decide.test.ts` stays as written and passes.

## Verification

```sh
./checks
node --test test/decide-finished.test.ts
node --test test/decide.test.ts
./bin/loom issue check plan/issues/0113-stop-parking-a-finished-run-that-names-a-candidate.md
```

## Non-goals

- Reading the jobs once for each pass in `src/tick.ts`.
- Any change to `settleCandidates`, `chargeFinished`, or `buildView`.
- An issue that a pass has already parked for this reason.
- Editing `LANES.md`.

## Surface delta

added: `test/decide-finished.test.ts`, `JOB-finished-run-settles`

modified: `src/core/decide.ts`, `specs/01-jobs.md`

## Size

S
