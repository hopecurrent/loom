# The proof stack

Status: proposed, 2026-11-30. This is the evidence plan for the custody and canonization rules.
It is a design note, not a spec.

No Java. The toolchain is Rust and Node only.

## The stack

| layer | tool | language | what it proves | what it does not prove |
|---|---|---|---|---|
| protocol model | Stateright | Rust | safety invariants over interleavings | liveness, unbounded state, the TypeScript code |
| Rust functions | Kani | Rust | assertions, panics, overflow, some UB within bounds | the protocol, the TypeScript code |
| UB / aliasing | Miri | Rust | undefined behaviour in the exercised paths | protocol invariants, completeness |
| TypeScript store | fast-check | Node | properties over generated inputs | concurrency, the Rust core |
| test quality | cargo-mutants | Rust | the Rust tests notice changed code | protocol design, TypeScript |
| test quality | StrykerJS | Node | the TypeScript tests notice changed code | protocol design, Rust |
| deep proof | Coq / Lean | OCaml / Lean | unbounded theorems about a model or extracted code | the TypeScript implementation by itself |

## The order

1. **Stateright** for custody: one lease, fence monotonic, expiry inclusive, stale write refused,
   attempts capped, terminal jobs never claimed or reaped.
2. **Stateright** for canonization: one canonizer per target, apply only at the expected version,
   tested state equals canonized state, offer gives at most one claim.
3. **Kani** for the small Rust functions: `next_fence`, `expired`, `fence_ok`, `pick`, `reapable`,
   `next_step`.
4. **Miri** on the Rust tests, so the model does not sit on undefined behaviour.
5. **fast-check** on the TypeScript store, with the same properties as the model.
6. **cargo-mutants** and **StrykerJS** to show the tests can fail.
7. **Coq / Lean** only when a trigger below is met.

## What each layer is for

**Stateright** is the protocol model. It explores every interleaving within a bound. It is the
first place a double lease or a stale write should fail.

**Kani** is the code model. It proves bounded properties of the Rust functions. It does not find a
bug between two workers, because it does not model the protocol.

**Miri** is not a proof. It is a check that the exercised Rust paths have no undefined behaviour.

**fast-check** is the bridge to the TypeScript store. It generates states and transitions and
checks the same invariants. It is evidence that the implementation agrees with the model, not a
proof of it.

**cargo-mutants** and **StrykerJS** answer a different question: would the tests notice if the code
changed? A proof of a model plus a weak test suite still leaves the implementation unproven.

## Coq / Lean

Coq and Lean can be useful, but not now.

What they buy:

- an unbounded proof, not a bounded model
- a mechanized state machine and its invariants
- a refinement proof from the model to a small kernel
- a machine-checked record that survives a reviewer who does not trust the test suite

What they do not buy:

- a proof of the TypeScript store
- a proof of the Node runtime
- a proof of the Rust implementation unless the Rust is verified or extracted from the proof
- speed of delivery

The practical bridge before Coq or Lean is a Rust code verifier: **Verus**, **Creusot**, or
**Prusti**. Those work on Rust contracts and are much cheaper than a proof assistant. Use them if
the Rust core needs code-level contracts.

## When Coq or Lean earns its place

- a bug would lose money or legal standing, and bounded model checking cannot reach it
- a customer or regulator asks for a machine-checked proof
- the protocol has unbounded versions or liveness properties that Stateright cannot cover
- the core is small enough to extract or verify as a kernel

Until then, the stack is Stateright, Kani, Miri, fast-check, and mutation. That is already much
stronger than “the tests pass,” and it is all Rust and Node.
