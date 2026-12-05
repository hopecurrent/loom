---
id: 0112-queue-a-next-attempt-with-no-input-commit
blocked-by: []
budget: 1
touches: [src/tick.ts, specs/01-jobs.md, test/tick-open.test.ts]
brief: plan/issues/0112-queue-a-next-attempt-with-no-input-commit.md
resolves: []
approved: 2026-12-05
size: S
---
# Queue a next attempt with no input commit

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

The second attempt of an issue never runs. The runner fails the job before the agent starts, with the reason `configuration`. The issue then stops with `used 2 of 2 attempts`.

Evidence, 2026-12-05, in the 0.1.1 install: the job `0105-write-a-whole-thread-to-the-store-2` has the state `failed`. The task of that job is `var/fix/0105-write-a-whole-thread-to-the-store-2.md` under the folder of the install, as an absolute path.

## Cause

`enqueueAttempt` in `src/tick.ts` gives every job the input commit of its thread. For a second or later attempt, `taskFor` writes the task to `var/fix/JOB.md` in the folder of the install. That file is outside the repository. The rule `JOB-input-commit` requires a task inside the repository when the job names an input commit, and `normalizeTaskPath` in `src/runner.ts` refuses the job.

## Seam

One expression in `enqueueAttempt` in `src/tick.ts`. This issue leaves the runner and the rule `JOB-input-commit` unchanged.

## What to build

Build exactly what this section lists. Use the names and the strings as written. When a point here cannot work as written, stop and say which point, and change nothing else.

- In `enqueueAttempt`, the call to `tx.enqueue` passes this value for `inputCommit`:

```ts
inputCommit: started.thread.attempts.length === 1 ? started.thread.inputCommit : null,
```

- The comment before `enqueueAttempt` says that a first attempt takes the input commit of the thread and that a later attempt names none.
- Add the rule `JOB-next-attempt-input` to section 2.2 of `specs/01-jobs.md`, after `JOB-input-commit`. The rule has this text:

```markdown
**`JOB-next-attempt-input`.** The job that the tick queues for the first attempt
of a thread MUST name the thread's input commit. The job that the tick queues
for a later attempt MUST name no `input_commit`, because its `task` is a file
that loom writes outside the repository. The tick MUST build the text of that
file from the issue as the thread's input commit holds it.
```

## Definition of done

`./checks` exits 0. `test/tick-open.test.ts` changes in one case and in no other place.

The case `a next attempt takes its task text from fixTaskText` gains one assertion, directly after the assertion on `queued?.task`:

```ts
assert.equal(queued?.inputCommit, null, "a next attempt names no input commit (JOB-next-attempt-input)");
```

This assertion fails on the base, where the value is the commit of `main`.

The case `a thread the owner handed in becomes a job on the pass after it is opened` stays as written and passes. That case asserts that a first attempt names the input commit of the thread.

`test/input-commit.test.ts` stays as written and passes. The case `a job with no input commit reads its task where it stands, as it always did` shows that the runner starts such a job.

## Verification

```sh
./checks
node --test test/tick-open.test.ts
node --test test/input-commit.test.ts
./bin/loom issue check plan/issues/0112-queue-a-next-attempt-with-no-input-commit.md
```

## Non-goals

- Any change to `src/runner.ts`, `src/fix.ts`, or the text of the task for a later attempt.
- A later attempt on a worker that cannot read the folder of the install. A container is one such worker, and a runner of GitHub is another.
- An issue that has already stopped with `used 2 of 2 attempts`.
- The number of attempts that an issue may use.
- Editing `LANES.md`.

## Surface delta

added: `JOB-next-attempt-input`

modified: `src/tick.ts`, `specs/01-jobs.md`, `test/tick-open.test.ts`

## Size

S
