---
id: 0003-port-the-fence
priority: 30
blocked-by: [0001]
touches: [src/core/, test/core.test.ts]
brief: plan/issues/0003-port-the-fence.md
---
# Task: Port the fence rules

Epic: `plan/goal.md`. `crates/loom-core` is the only tested part of loom. Port its states, expiry and selection to TypeScript, with the Rust tests as the specification, not as inspiration.

## Seam

custody: who holds a job and until when

## What to build

- `src/core/` holds states, fence, expiry and selection, with no IO and no clock argument omitted
- every test in `crates/loom-core/src/lib.rs` exists in `test/core.test.ts` with the same name and the same assertion
- expiry is inclusive: a heartbeat exactly at `until` is refused
- a claim and a reap each advance the fence
- no `Date.now()` in `src/core`: `now` is a parameter

## Invariants

1. every rule takes `now`; the core reads no clock
2. expiry is inclusive: at `until` the holder is already late
3. a claim and a reap each advance the fence

## Mechanism, by tier

- Tier 3: states, fence and expiry are three pure modules
- Tier 4 is a property. No sequence of heartbeats extends a lease past `until`
- Tier 5: every Rust test in `crates/loom-core` exists with the same name
- Tier 6: the tests that exist must fail if their rule is deleted

## Steps

1. port states and fence
2. port expiry and selection
3. port the tests one for one

## Definition of done

`src/core` holds states, fence, expiry and selection with no IO and no clock.
Every test in `crates/loom-core/src/lib.rs` exists in `test/core.test.ts` under the same name.
The expiry refuses a heartbeat exactly at `until`.

## Verification

`node --test test/core.test.ts` passes with the Rust tests' names.
`expiry_is_inclusive_at_the_boundary` runs a heartbeat exactly at `until` and expects a refusal.

## Non-goals

- porting the `crates/loom` API, MCP, and gate crates
- storing anything in the core

## Surface delta

new: `src/core/`, `test/core.test.ts`

## Size

M
