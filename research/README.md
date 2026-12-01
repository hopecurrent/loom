# Research: hosting the agents and their builds

Collected 2026-11-29. Answers one question — **where do the workers run, and what
does a month of it cost** — with the arithmetic shown and every price cited to a
dated document in `../references/`.

This is **analysis, not spec and not a decision**. `specs/` stays normative,
`plan/` holds the choices as lane briefs, and `references/` holds only the
external documents. Nothing here changes loom's behaviour or commits to a
purchase. When an idea here is accepted, it becomes a file in
`plan/issues/`, and this folder is the evidence behind it.

## Read in this order

| file | question it answers |
|---|---|
| **`REPORT.md`** | the whole argument in one place, session-shaped |
| `09-sessions.md` | slots, trees, arrivals, staged containers, the 20 GB fit |
| `10-build-systems.md` | container build systems, sandboxes, and why not Modal or E2B |
| `11-scope.md` | Linux/web in the fleet; Tauri and Apple on the release path |
| `12-prior-art.md` | is the agent in the dev loop new — and what is ours to build |
| `13-integration.md` | what happens between "finished" and "on main", and what you do |
| `14-necessary.md` | necessary or neurotic, with a test instead of an opinion |
| `15-merge-queues.md` | the merged-tree problem in prior art: Zuul, Bors, GitHub, Mergify |
| `16-github-agents.md` | agents as PR contributors, policy protection, and the honest fork |
| `17-roles-and-costs.md` | the six roles, their vendors, and a USD cost model with the dials exposed |
| `18-workflow.md` | **your loop**: issue gate → dispatch → sandbox → PR → CI → fix → merge, priced |
| `01-workload.md` | what one tree costs a machine, and why burstiness rules |
| `02-hosting.md` | fixed box vs per-minute vs sandbox, priced per core-hour |
| `03-cache-and-disk.md` | what a warm build is worth, and why disk bites first |
| `04-isolation.md` | what to wall off, and when a microVM is worth paying for |
| `05-model-cost.md` | the bill that actually scales with the work |
| `06-verification.md` | checks above the language level, their cost, their tier |
| `07-products.md` | what Copilot, Cursor, Devin and OpenHands sell, and what they do not |
| `08-cloudflare.md` | sandboxes, the price of idle RAM, and the 20 GB ceiling |
| **`ideas.md`** | the configurations, side by side, with a recommendation |

The one-paragraph version: the work is a **session** (design 1–2 h, then 10–30
tasks for 2–4 h, unattended), so five slots and a batch gate matter more than
average throughput; a task is $0.05–$2 of tokens and the machine is $5–68 a
month, so the model is the bill; per-second sandboxes beat a box below ~20
core-hours a day and lose by 3–8x above it; measure first, then buy the smallest
thing that fits the session.

## Method

- **Prices are snapshots, not facts.** Every figure traces to a file in
  `../references/`, whose name carries the fetch date and whose first line
  carries the URL. Check the date before quoting one.
- **Excl. VAT**, converted at ~1.08 USD/EUR where a dollar figure appears. VAT
  is a cash-flow detail for a business that reclaims it.
- **JS-rendered pages are thin.** Hetzner's server auction and the cloud price
  calculator do not survive text extraction; those are marked *unverified*
  rather than guessed.
- **Assumptions are written down**, especially the token envelope in
  `05-model-cost.md`. Argue with the assumption, not the multiplication.

## Refreshing a source

```sh
./fetch.py --name r2-pricing https://developers.cloudflare.com/r2/pricing/
```

Writes `../references/<name>-<YYYY-MM-DD>.txt` and refuses to overwrite an
earlier day's snapshot. Then update `../references/INDEX.md` if the file is new,
and re-read any note that quotes the number.

## What is still missing

- **Real numbers from the real repository.** Per-tree time, target-dir size,
  cache hit rate. `bench/measure.py` produces them; roadmap 0.0.2a owns it.
- **A real token count per task.** The envelope in `05-model-cost.md` is a
  model; the first ten recorded jobs replace it.
- **Hetzner auction and cloud calculator prices**, which need a browser.
- **Electricity or colocation**, if the box ever stops being rented. Not
  modelled, because it is not on the table at this size.
