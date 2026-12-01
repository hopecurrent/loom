# 0001. Measure one sandbox, twice

Phase: 0 — decide · depends on: none · size: S

## Goal

Run the real repository in a Cloudflare Sandbox once cold and once with a warm
`sccache` bucket, and record the numbers the architecture depends on. No product
code is merged from this issue; its output is a measurement file and a go/no-go.

## Definition of done

- [ ] a `standard-3` sandbox starts, checks out the repository, and runs `cargo build` and `cargo nextest`
- [ ] sccache is configured against R2 and reports hits/misses on the second run
- [ ] `plan/measurements.md` records: sandbox start time, cold build, warm build, RSS peak, target-dir size, sccache hit rate, and USD per run
- [ ] the second run is at least 3x faster than the first, or the issue records why the 20 GB architecture is rejected

## Verification

the measurement file is the evidence; a reviewer can re-run the two commands and get within 20% of the numbers

## Non-goals

no dispatcher, no session, no GitHub App, no cost ledger yet — this is a spike

## Surface delta

files in `plan/` and `.repos/` only; no product surface
