# 0004. Port the fence and the store

Phase: 2 — core · depends on: 0002 · size: L

## Goal

Move `loom-core`'s states, expiry and fence rules and `loom-store`'s custody
transaction into TypeScript on Durable Object SQLite, with the existing Rust
tests as the specification.

## Definition of done

- [ ] `loom-core`'s unit tests exist in TypeScript and pass, including inclusive expiry
- [ ] the custody transaction is a single SQLite transaction in the DO, and a concurrent claim cannot double-grant
- [ ] a stale fence is refused: the test that exists in `crates/loom-store/tests/custody.rs` exists here and fails without the check
- [ ] the Rust crates are left in place but marked superseded in `plan/PLAN.md`

## Verification

the ported tests are the proof; each one must fail if the corresponding rule is removed (checked by the mutation run on the diff)

## Non-goals

no HTTP door beyond what the test needs, no sessions, no sandbox

## Surface delta

new: `src/core/*.ts`, `src/store.ts`, DO migrations
