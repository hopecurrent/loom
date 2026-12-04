---
affects: [0036, 0042, 0047, 0048, 0049]
owner: the owner
expires: 0074
status: closed
---
# No large issues

On 2026-12-03 the one issue marked `L` that ran spent $0.49 in ten minutes and
landed no commit. Two issues marked `S` and `M` reached the 30-minute limit
with their work uncommitted. The issues that landed were small, and each cost
under $0.03. The owner's word: "anything marked L needs to go", and "we should
split things into the smallest work item as possible".

The change is permanent. No deferral waits to expire, and the `Amended:` line
at the top of each issue is the catch-up.

## What the tree said

The line numbers are those of commit `6b26a7a`, before the `Amended:` lines.

- `plan/issues/0036-the-agent-runs-in-a-container.md`, line 8: "size: L"
- `plan/issues/0042-spending-caps.md`, line 8: "size: M"
- `plan/issues/0047-decide.md`, line 8: "size: L"
- `plan/issues/0048-the-tick.md`, line 8: "size: L"
- `plan/issues/0049-the-job-names-its-input.md`, line 8: "size: M"

Each of the five was one work item for one run.

## What it says now

- An issue holds one behaviour and the test that holds it. An issue is `S` or
  `M`. `L` means split (0054).
- Each issue lands green alone, because the gate runs every check on every
  issue.
- The principal keeps issues small. The issue check refuses a large one.

## What each issue does

- `0036`: nothing. It does not run. 0070 to 0074 build the container, in five issues.
- `0042`: nothing. It does not run. 0050 to 0053 build the caps, in four issues.
- `0047`: nothing. It does not run. 0056 to 0061 build `decide`, in six issues.
- `0048`: nothing. It does not run. 0065 to 0069 build the tick, in five issues.
- `0049`: nothing. It does not run. 0062 to 0064 build the job's fields, in three issues.
