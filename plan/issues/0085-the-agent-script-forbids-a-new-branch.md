---
id: 0085-the-agent-script-forbids-a-new-branch
blocked-by: [0076-the-agent-script-reports-each-reply]
budget: 1
touches: [deploy/agent.sh, test/agent-script.test.ts]
brief: plan/issues/0085-the-agent-script-forbids-a-new-branch.md
resolves: []
approved: 2026-12-04
size: S
---
# The reference agent script tells the worker to stay on its branch

Accepted by the owner, 2026-12-04. Written by the principal.

The reference agent script tells the worker to commit on the current branch. It does not forbid a new one. On 4 Dec a worker read a rule in `AGENTS.md` that was for hand work, and made a branch.

## Seam

The agent command's prompt.

## What to build

- The prompt in `deploy/agent.sh` gains one sentence: do not make a branch,
  and do not switch to another one.
- The sentence stands before the brief's text.

## Definition of done

`./checks` exits 0. A case in `test/agent-script.test.ts` runs the script with a fake agent that prints its prompt, and asserts that the prompt holds the sentence. It fails on the base.

## Verification

```sh
./checks
node --test test/agent-script.test.ts
./bin/loom issue check plan/issues/0085-the-agent-script-forbids-a-new-branch.md
```

## Non-goals

- Changing the live deployment's script. The principal does that with the owner's go.
- Any change to `src/`.
- Editing `LANES.md`.

## Surface delta

modified: `deploy/agent.sh`, `test/agent-script.test.ts`

## Size

S
