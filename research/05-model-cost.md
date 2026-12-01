# The model is the bill

Status: 2026-11-29. Answers: **what does one task's worth of tokens cost, and
what does a month of tasks cost?** This is the honest correction to any plan
that reads "$50 a month" as the whole budget.

## So what

A machine is €40–60 a month. **Tokens are $0.05–$2 per task, and the fleet's
purpose is to run tasks.** At 100 tasks a day the model costs 10–50x the box;
at 10 tasks a day it costs about the box. Any budget has to say which number it
is capping.

There are three ways to make the model cost behave, and they are not
interchangeable:

1. **metered API + a cheap tier for the bulk, a strong tier for review;**
2. **a flat-rate subscription seat** (fixed monthly, usage-limited), good for a
   human and one worker, awkward for a fleet;
3. **fewer tasks**, which is the only one that is guaranteed to work.

## Prices, 2026-11-29

Per million tokens, standard tier, USD. `hit` is the cached-input read price.

| model | input | output | cache hit | cache write (5m) |
|---|---|---|---|---|
| Claude Opus 5.5 | 4.00 | 20.00 | 0.20 | 5.00 |
| Claude Sonnet 5.5 | 2.00 | 10.00 | 0.10 | 2.50 |
| Claude Haiku 5.5 (≤100k prompt) | 0.10 | 0.50 | 0.01 | 0.125 |
| Claude Haiku 5.5 (>100k prompt) | 0.50 | 2.50 | 0.05 | 0.625 |
| GPT-6.2 Sol | 2.00 | 10.00 | 0.10 | — |
| GPT-6.1 Terra | 0.50 | 2.50 | 0.025 | — |
| GPT-6 Luna | 0.05 | 0.25 | 0.005 | — |

Sources: `../references/anthropic-api-pricing-2026-11-29.txt`,
`../references/openai-pricing-2026-11-29.txt`.

Two traps in the table:

- **Haiku's price depends on prompt length.** Over 100k tokens the prompt costs
  5x, and cache reads count toward that length. A cheap model fed a large
  context is not cheap. Keep the cheap tier's context small on purpose.
- **Batch is 50% off but asynchronous.** Good for a nightly reviewer, a
  changelog, a mutation-triage summary. Useless for an agent waiting on a
  reply.

Subscriptions, for comparison: Claude Pro $20/month, Max $100/month (includes
$100 of API credits, 5x Pro usage), Ultra $200/month. Source:
`../references/anthropic-pricing-2026-11-29.txt`. A subscription is a *usage
window*, not a token budget: a worker running all day hits the window, and then
it is idle or paying API rates. It is the right shape for the human and for one
long-running worker, not for ten.

## One task, costed

Assumptions, written down so they can be argued with. A mid-level refactor on a
Rust/Tauri repository:

| quantity | value | why |
|---|---|---|
| live context | 40–80k tokens | repo instructions, task, the files in play |
| turns | ~25 | read, edit, build, read the error, edit |
| fresh input per task | ~200k tokens | tool output and file reads, seen once |
| cached input per task | ~1.5M tokens | the live context re-sent each turn |
| output per task | ~20k tokens | patches, explanations, test code |

At Sonnet 5.5:

```
cache writes   60k × $2.50/M  = $0.15
cache reads   1.5M × $0.10/M  = $0.15
fresh input   200k × $2.00/M  = $0.40
output         20k × $10.00/M = $0.20
                               ------
                               $0.90  per task
```

Add ~30% for retries and failed attempts: **~$1.20 per task**. A cheap tier
(GPT-6 Luna, or Haiku with a small context) lands at **$0.05–$0.25**; a strong
tier (Opus 5.5) at **$1.80–$2.50**.

That is the whole model. Everything else is multiplication.

## A month, priced

Tasks/month = tasks/day × 30, with the 30% retry factor included.

| tier | $/task | 10/day | 20/day | 50/day | 100/day |
|---|---|---|---|---|---|
| cheap (Luna / Haiku, small ctx) | 0.10 | **$30** | **$60** | $150 | $300 |
| mid (Terra / Sonnet-lite use) | 0.35 | $105 | $210 | $525 | $1,050 |
| strong (Sonnet 5.5) | 1.20 | $360 | $720 | $1,800 | $3,600 |
| strongest (Opus 5.5) | 2.30 | $690 | $1,380 | $3,450 | $6,900 |

Now put the box next to it: **$45–65/month, flat.** At 10 tasks/day the model
is a rounding error beside a strong tier and the box is half the bill. At 100
tasks/day the box is a rounding error beside the model.

## What $50, or $100, actually buys

If the cap is the **total** bill, the box comes out of the token money. That
arithmetic is uncomfortable and it is the one that applies:

| total | shape | left for tokens | tasks/day, cheap | mid | strong |
|---|---|---|---|---|---|
| **$50** | netcup RS 2000 ($44) | $6 | 2 | 0.6 | 0.2 |
| **$50** | laptop + cache ($1) | $49 | 16 | 4.7 | 1.3 |
| **$100** | Hetzner AX41 ($64) | $36 | 12 | 3.4 | 1.0 |
| **$100** | laptop + cache ($1) | $99 | 33 | 9.4 | 2.7 |

(Cheap $0.10, mid $0.35, strong $1.20 per task, retries included.)

Read that table twice, because it reverses the obvious conclusion: at a fixed
total budget, **the box costs tasks**. What it buys instead is concurrency,
survival, and not compiling on the laptop you are using — not throughput. If
the goal is "as many tasks as possible for $100", the laptop wins. If the goal
is "the queue drains while I work", the box is the purchase and the task rate
is whatever the rest of the budget allows.

With the cap on **infrastructure only** the picture is the familiar one: $50
buys a box, $1–4 buys a cache bucket, and the model is a separate metered line
with a per-worker cap.

The pattern is not subtle: **the budget cap is a task-rate cap.** If the queue
is 100 tasks a day, no hosting choice makes the total $100; the model alone is
$300–$3,600 depending on tier. The honest framing is "infra ≤ $50, model capped
at $X, therefore ≤ Y tasks a day", and Y is the number the owner actually
decides.

One caveat on the cheap tier: $0.10 assumes it succeeds in one pass. A weak
model that needs three attempts, or a human cleaning up after it, is not
cheap. The 30% retry factor is probably too low below the mid tier.

## Controls that matter more than the price list

- **Per-worker spend-capped keys.** One runaway loop can outspend the box in an
  hour. A cap turns it into a failed job.
- **Prompt caching, deliberately.** Cache the stable prefix (instructions, repo
  map) and keep it stable; a timestamp or a reordered tool list in the prefix
  turns every hit into a write, at 25x the hit price.
- **A cheap tier where it is good enough.** Search, file location, test
  scaffolding and doc updates do not need the strong model. Reserve it for the
  patch and the review.
- **A reviewer pass, not a second author.** Pay for a strong model to read the
  diff and the tests once; do not pay it to re-do the work.
- **Batch for everything that can wait.** Nightly triage, changelogs, summaries
  at 50% off.

## Uncertainties

- The token envelope above is a model, not a measurement. `loom` records what a
  job did; the first ten real jobs should be turned into a real per-task token
  count, and this table replaced.
- Cache-hit rates across tasks depend on the agent's prompt construction. If
  the harness reorders context per turn, expect fewer hits and a higher bill.
- Prices move. The snapshot dates are in the filenames for exactly this reason.
