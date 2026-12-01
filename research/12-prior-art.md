# Is an agent in the dev loop new?

Status: 2026-11-29. Answers: **is this a new idea, or is it being sold already,
and if so why is any of it ours to build?**

## The short answer

The agent is not new. By late 2026 the hosted coding agent is a product
category:

| product | what it does | source |
|---|---|---|
| GitHub Copilot cloud agent | a session that edits a repo in a cloud sandbox, an Actions runner, or a *remote custom environment* you run | https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent |
| Cursor cloud agents / automations | background agents from the mid tier up | https://cursor.com/pricing |
| Devin, Claude Managed Agents, OpenAI Agents API, Gemini managed agents | the vendor runs the loop in **your** sandbox, sending commands and file edits into a container you own | https://developers.cloudflare.com/sandbox/coding-agents/ |
| OpenHands Agent Canvas | self-hosted control center that runs Pi, Claude Code, Codex, OpenCode against your own machines | https://raw.githubusercontent.com/All-Hands-AI/OpenHands/main/README.md |
| Claude Agent SDK | the loop itself as a library, where you supply the tools, sandbox, and policy | https://docs.claude.com/en/api/agent-sdk/overview |

That last row is the important trend: **"vendor loop, your sandbox"** is now a
supported integration shape. Devin Outpost, Cursor's self-hosted session, Claude
Managed Agents and OpenAI's self-hosted environment all deploy into a customer's
container. The execution substrate is being commoditised *right now*, and it is
the part the market is solving.

## What is not being solved

Three things, and they are exactly the three this repository is about:

1. **Admission is the merged tree, not the branch.** The products above end at a
   pull request. A branch that is green alone and red with its neighbour is the
   normal case when ten agents work on one repository (`specs/04-gate.md`,
   `crates/loom/tests/gate.rs`). No vendor can own that, because it depends on
   *your* bar and *your* main.
2. **A late writer must not overwrite.** The products assume one agent per
   session. A fleet has several, some of which die and wake up. Custody, a lease,
   and a fence are a broker's job (`specs/02-leases.md`) and no agent product
   ships one.
3. **The task must arrive with its verification.** Agents are good at writing a
   test that passes; the gate's job is to notice one that *cannot fail*
   (`06-verification.md`). That is a property of the task and the bar, not of the
   model.

So: the agent in the dev loop is a solved, commoditised, rented problem. The
**admission** of agent work is not, and it is small — a broker, a fence, a gate,
a session — which is why it is not a product and why you are building it.

## Why it feels like "why am I doing this myself"

Because the market's unit is **one pull request per session**, and your unit is
**a session of 10–30 tasks with a deadline**. Every product above is priced and
shaped for the first: a seat, a session, a PR, a human review. None of them
answers "22 of 25 landed, 3 failed, 1 needs a decision" at 5pm, because that
sentence requires a queue, a fence, and a merged-tree gate.

There is also a real chance the gap closes: GitHub's coding agent already
accepts a *remote custom environment*, and if it ever accepts a *bar* and a
*merge queue* in that environment, the middle of this design disappears. What
would remain is the part that is cheap to keep: the task's verification
requirement and the record of what was proven.

## What is genuinely new in this design

- A **session** as the unit of work: 10–30 tasks, one definition of done, one
  ETA, one result, delivered as a sentence.
- A **bar split by cost**: fast per-candidate checks (affected only, selected by
  the diff), slow proof after the batch.
- **Verification above the language level as a task requirement**, not a CI
  afterthought: property, model, proof and mutation evidence in the task's own
  definition of done.
- **The gate as the only writer**: no agent, no model, no tool can land; only a
  merged tree that equals the tested tree.

That is the part worth owning, and it is already half built.

## The uncomfortable version

If the goal were "an agent that writes code", the honest advice would be to rent
one and stop. The goal is "a queue of agent work that is safe to accept without
reading it", and that is a different product: the agent is the commodity, the
admission is the asset.
