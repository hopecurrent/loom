# The product landscape: what is already sold

Status: 2026-11-29. Answers: **can this be bought instead of built, and what do
the products get right?** Prices below are from `../references/`; anything not in a
snapshot is marked as unverified.

## So what

Every product here sells the **agent** — a seat, a session, a credit pool — and
most now sell an **environment** to run it in. None of them sells the thing that
actually limits a fleet at volume: a gate that proves the **merged tree** is the
tree the checks saw. That part is still ours, and it is the reason the machine
layer exists as its own thing.

The second observation is pricing shape. They converge on per-seat or
per-session allowances with concurrency caps; a €59 box gives 4–5 concurrent
workers and no cap on sessions. At one owner and a bursty queue, the box is the
cheaper axis and the product is the convenience.

## What is on the market

| product | what it is | price (verified) | concurrency | what it does not give you |
|---|---|---|---|---|
| **GitHub Copilot cloud agent** | a session that runs in a cloud sandbox, an Actions runner, or a remote custom environment; configurable runners and firewall | Pro $10, Pro+ $39, Max $100; Business $19/seat, Enterprise $39/seat; credits, $0.01 each beyond the pool | plan/credit-shaped | your repository's bar; a merged-tree gate; a lease with a fence |
| **Cursor** | IDE-first, cloud agents and automations from the mid tier | Free, Plus $8, Premium $30, Super $100, Ultra $200; third-party models billed at API list price | plan-shaped | the same, plus it is an IDE product first |
| **Devin** | a hosted agent product with sessions and quotas | Free, Pro $20, Max $200, Teams $80 flat | quota and session-shaped | your bar, your gate, your box |
| **OpenHands Agent Canvas** | self-hosted control centre: runs OpenHands, Claude Code, Codex, Gemini, **Pi**, OpenCode or any ACP agent, locally, in Docker, on a VM | free (open source); you pay for the machine and the model | your machine | a lease/fence model, a merged-tree gate, a landing record |
| **Claude Code / Codex / Pi** | the agent loop itself, run against a checkout | subscription or metered tokens (`05-model-cost.md`) | one session each | everything about machines and custody |

Sources: https://docs.github.com/en/copilot/get-started/plans,
https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent,
https://cursor.com/pricing,
https://devin.ai/pricing,
https://raw.githubusercontent.com/All-Hands-AI/OpenHands/main/README.md.

Two details from the GitHub page that are worth stealing rather than
reinventing:

- **The environment is a choice, not an identity.** Copilot's cloud agent runs
  on a GitHub Actions runner, a cloud sandbox, or a *remote custom
  environment*, and the trade is stated plainly: the Actions environment gets
  custom compute, network and setup steps and self-hosted runners; the cloud
  sandbox gets cross-surface sessions but no custom compute. That is exactly
  loom's split — the box is the custom environment, and the gate is what the
  box adds.
- **The firewall and the runner are configuration.** They treat egress
  allowlists and runner choice as first-class settings. loom's equivalent is
  the container's network policy and the worker image; `04-isolation.md` says
  the same thing without the marketing.

## What to adopt, and what to refuse

**Adopt**

- **An agent backend, not an agent runtime.** OpenHands runs Pi, Claude Code,
  Codex, Gemini; decision 0001 already says loom runs one command and never
  learns what it is. This is confirmation, not a new argument.
- **Spend caps as a product feature.** Every one of these products meters the
  model and shows the balance. loom should meter per worker and cap hard
  (`04-isolation.md`); a fleet without a per-worker cap is one loop away from a
  surprise bill.
- **A session that survives the client.** Their pitch is "start it and close
  the laptop". That is the same property loom gets from a broker and a reaper,
  and it is worth stating as a user-visible benefit rather than an
  implementation detail.

**Refuse**

- **Seat-based pricing.** It prices a *person*; the fleet is one owner and many
  workers. The box prices *machines*.
- **Their sandbox as our build environment.** Per-minute billing charges for
  the model's thinking time and for 20 GB of target directory
  (`02-hosting.md`). A sandbox is the right place for a *shell*; it is the
  wrong place for a Rust link.
- **A second agent runtime inside loom.** Same reason as decision 0001: the
  character, the model and the permissions stay with the caller.
- **Their gate.** None of them has one, and the one thing this repository has
  actually proven is that a green branch is not a green merge
  (`crates/loom/tests/gate.rs`).

## Build vs buy, in one line each

- **Buy the agent.** It is a fast-moving product with a model behind it; do not
  write one.
- **Buy the machine.** €40–60 a month, and price per core-hour beats every
  per-minute option at the heavy tier.
- **Build the gate.** It is the part nobody sells, it is already built here,
  and it is the only thing that turns a queue of green branches into a tree
  that was actually tested.

## What is not covered here

- Whether any of these products would accept a **custom check command** as a
  merge gate. Some CI products would, with enough configuration; the argument
  against (decision 0001) is that you then run a general CI system to get a
  specific property, and the fleet's own broker is already smaller than that
  configuration.
- Enterprise pricing, annual discounts, or anything negotiated. Not relevant at
  one owner.
- The relative quality of the agents themselves. That is the caller's decision
  and it changes monthly; loom's job is to run whichever command it is given.
