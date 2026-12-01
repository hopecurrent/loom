# Necessary, or neurotic?

Status: 2026-11-29. Answers: **if it cannot be bought, is building it a sign
that the problem is real or that the thinking has run away?**

## The honest split

| thing | necessary? | why |
|---|---|---|
| a worktree and a target dir per job | **yes** | the only way two builds share one repo |
| a bar, owned by the target repo | **yes** | without it "green" means "the agent said so" |
| the gate: bar from `main`, land the tested tree | **yes** | ten green branches are not a green merge; this is the whole product |
| a queue with arrivals | **yes** | 25 candidates over four hours is a queue, even if nobody calls it one |
| a session object and one push | **yes** | the owner is not at a desk; polling is not a report |
| a fence on custody | **yes if workers die or pause** | they do; the alternative is a silent overwrite |
| speculation, batching, bisect | **later** | only when ρ > ~0.7 in a real session |
| multi-repo, multi-user, quotas | **no** | one owner, one repository, until it is not |
| an agent runtime, a plugin system, a UI | **no** | decision 0001 already rejects the first; the other two are preference |
| Kubernetes, autoscaling | **no** | the queue is minutes wide, not clusters wide |

## What the research actually bought

It was not free, and it was not decoration. In three passes it changed the
answer four times:

1. Tauri out of the development loop → image halved, target dir halved, 20 GB
   stopped being a risk;
2. Cloudflare in, then priced against per-second sandboxes → the "no server"
   option became real but not free;
3. hourly dedicated is not parkable → Fly/Hetzner Cloud became the session
   substrate;
4. the merge queue, not the workers, decides whether a session finishes →
   affected-only testing became a requirement rather than an optimisation.

Had any of those gone the other way, the first machine would have been the wrong
machine. That is the test for whether research was worth it: did it change a
purchase or a spec? This one changed both.

## Where the neurosis risk actually is

Not in the gate or the fence. In these:

- **building a fleet before a session** — optimising throughput when the pain is
  admission;
- **a second abstraction layer** — a "capability" DSL, a plugin registry, a
  workflow engine, when a shell command in a checkout is enough;
- **multi-tenant anything** before there is a second tenant;
- **polish** — a UI, a dashboard, a live log viewer, before the sentence works.

The discipline that keeps it small is already in the repo: one binary, SQLite,
no daemon but the broker, no network dependency in the rule layer, and a spec
per requirement rather than a framework.

## The test, so it is not a matter of taste

Measure the session, not the mood:

| observation after a month | conclusion |
|---|---|
| sessions of 5–8 tasks, 2 slots | the fleet was imaginary; the laptop or a single container would do |
| queue never exceeds 2 | drop speculation and batching; the gate is fast enough |
| ρ (queue utilisation) stays under 0.3 | the bar can stay slow; the deadline is not at risk |
| most rejections are clippy/format | the agent prompt or the bar's order is wrong, not the infrastructure |
| most rejections are conflicts | the tasks are too large; split them, do not add machines |
| the sentence is never read | the push is wrong, or the session is not the unit |

None of those outcomes makes the gate unnecessary. They might make the fleet
unnecessary, which is a different and much cheaper finding.

## Why it cannot be bought

The market's unit is **one developer, one task, one pull request**. Every hosted
agent is priced and shaped for that. This case is **one owner, one repository,
25 concurrent tasks, a bar the owner owns, and a deadline in the afternoon** —
a segment the vendors do not serve, not a problem the owner is imagining.

The corollary is the uncomfortable half: if the queue is usually two tasks, the
segment is imaginary too, and the honest move is to stop at the broker, the
gate, and a shell loop. The measurement in the table above is what tells you
which one you are in.
