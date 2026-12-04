---
id: 0039-the-approved-port
blocked-by: []
budget: 2
touches: [src/approved.ts, src/land.ts, src/main.ts, test/approved.test.ts, test/approved-policy.test.ts, README.md, AGENTS.md, LANES.md]
brief: plan/issues/0039-the-approved-port.md
resolves: [runtime-unattended-run-conditions]
size: M
---
# The approved port, and its first adapter

Accepted by the owner, 2026-12-03. Written by the principal.

Loom has no notion of an approved issue. A weaver takes `--issues=a,b,c`, typed
by hand, and ignores the `blocked-by`, `priority` and `budget` lines in an
issue's front matter. The spec's rule `runtime-unattended-run-conditions` makes
the owner's approval of an issue the only approval a run needs, so loom must be
able to read it.

The owner's word, 2026-12-03: "approved" is a port, with an adapter behind it.

## Seam

The core and whatever records the owner's approval. The core asks which issues
the owner approved; an adapter answers.

## What to build

- `src/approved.ts` holds the port `Approved`, with one call,
  `approved(repo)`. It returns one record per approved issue, holding the issue
  id, the task path, the `blocked-by` ids, the priority (default 0), and the
  budget (absent when the issue states none).
- The first adapter reads the front matter of `plan/issues/*.md` at the
  repository's `main` commit, with `git show`. An issue counts as approved when
  its front matter holds `approved: YYYY-MM-DD`. The adapter never reads the
  working tree, so an uncommitted edit approves nothing.
- `loom approved --repo=NAME` prints one line per approved issue, in id order.
- The lander treats approval as policy. It refuses, with reason `policy`, a
  candidate whose diff adds, removes or changes an `approved:` line in any
  file under `plan/issues/`. Only a commit made outside the gate can approve.
- `README.md` and `AGENTS.md` name the verb and the line.

## Invariants

1. A run cannot approve work. The lander refuses the diff. (Tier 6: a test in
   `test/approved-policy.test.ts` lands a branch that adds the line and asserts
   the refusal and an unmoved `main`.)
2. Approval comes from `main` alone. (Tier 6: a test edits the working tree,
   commits nothing, and asserts an empty answer.)
3. A malformed date approves nothing, and the adapter names the file. (Tier 6.)

## Definition of done

`./checks` exits 0. `test/approved.test.ts` and `test/approved-policy.test.ts`
pass, and both files' cases fail on the base. `loom approved` exits 0 with one
line per approved issue, and exits 2 with no `--repo`.

## Verification

```sh
./checks
node --test test/approved.test.ts test/approved-policy.test.ts
./bin/loom issue check plan/issues/0039-the-approved-port.md
```

## Non-goals

- Deciding which approved issue is ready to run. 0040 does that.
- A second adapter (the queue repository, a hosted tracker).
- Changing `src/weaver.ts`.

## Surface delta

added: `src/approved.ts`, the `approved` verb, `test/approved.test.ts`, `test/approved-policy.test.ts`

modified: `src/land.ts`, `src/main.ts`, `README.md`, `AGENTS.md`, `LANES.md`

## Size

M
