---
affects: [0067, 0077]
owner: the owner
expires: 0067
status: closed
---
# A blocked issue waits for the land

On 2026-12-04 the worker for 0077 spent $0.27 in fifteen minutes and the
principal's watchdog stopped it. Its code for the two actions stood. It could
not make one case pass: "A blocked issue starts only after its blocker lands."
No tick can land before 0067, so a test in 0077 cannot show that case. The
fault was the brief's.

The change is permanent. No deferral waits to expire, and the `Amended:` line
at the top of each issue is the catch-up.

## What the tree said

The line numbers are those of commit `21240d6`.

- `plan/issues/0077-the-tick-opens-a-thread-and-queues-a-job.md`, line 34: "A blocked issue starts only after its blocker lands."

## What it says now

- 0077 shows an approved issue that becomes a thread and then a job, and a
  stopped tick that the next tick completes.
- 0067 shows the blocked issue, because 0067 is where a tick lands.

## What each issue does

- `0067`: gains the case of a blocked issue that starts after its blocker lands.
- `0077`: drops that case.
