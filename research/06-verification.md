# Verification above the language level

Status: 2026-11-29. Answers: **which checks make an agent's testing believable,
what do they cost in minutes, and which of them may block a merge?**

The work has a property that shapes the whole machine: each task *adds surface
area* and is expected to arrive with verification the type system cannot give
you. A bar of `fmt + clippy + tests` rewards an agent for writing tests that
pass, not tests that would fail if the change were wrong. The tools below are
how that gap gets closed, and they differ by two orders of magnitude in cost.

## So what

- The **cheap** checks (seconds to ~2 minutes) belong in the per-candidate bar.
- The **expensive** ones (10–60 minutes) belong on `main`, nightly, sharded.
- **A mutation run is evidence, not a gate.** A surviving mutant is a finding
  about test strength; blocking a merge on it makes the gate the bottleneck and
  rewards deleting the assertion instead of fixing it.
- The single highest-value check for agent work is not on this list because it
  is not a tool: **the new test must fail on the base tree.** One extra build,
  and it catches the most common agent failure — a test that asserts nothing.

## The tools

| tool | what it is above the language | cost | catches |
|---|---|---|---|
| **`proptest`** | property tests with shrinking | seconds–minutes, tunable by `PROPTEST_CASES` | edge cases a hand-written example missed |
| **revert check** (harness, not a crate) | run the new tests against the base source; they must fail | one build | tests that cannot fail |
| **`cargo-semver-checks`** | lints the public API diff for semver breakage | ~1 min per crate | accidental breaking change in an expanding surface |
| **`cargo-public-api`** | renders and diffs the public API | ~1 min | surface growth nobody asked for |
| **`cargo-deny`** | advisories, licences, banned crates, sources | seconds | supply-chain drift |
| **Stateright** | embedded model checker; explores every interleaving of a protocol | seconds–minutes with bounds | a lease/fence/custody bug that a test would only hit sometimes |
| **Kani** | bounded model checking via CBMC; `#[kani::proof]` harnesses | minutes per harness; may time out | panics, overflow, and assertion violations for all inputs within bounds |
| **Miri** | interpreter that detects undefined behaviour | 10–100x slower than a test run | UB in `unsafe`, aliasing, uninitialised memory |
| **`cargo-mutants`** | edits the code and checks the suite notices | 20–40 min for a diff | weak assertions, untested branches |
| **`cargo-fuzz`** | coverage-guided fuzzing | time-budgeted | panics in parsers and decoders |
| **the `loom` crate** | permutation-tests concurrent `std::sync` use | seconds–minutes | a race a stress test would flake on |
| **`cargo nextest`** | runner: sharding, retries, timeouts, JUnit | faster than `cargo test` | a hung test that would otherwise wedge a worker |

Sources: https://raw.githubusercontent.com/proptest-rs/proptest/main/proptest/README.md,
https://raw.githubusercontent.com/obi1kenobi/cargo-semver-checks/main/README.md,
https://raw.githubusercontent.com/cargo-public-api/cargo-public-api/main/README.md,
https://raw.githubusercontent.com/stateright/stateright/master/README.md,
https://raw.githubusercontent.com/model-checking/kani/main/README.md,
https://raw.githubusercontent.com/rust-lang/miri/master/README.md,
https://raw.githubusercontent.com/sourcefrog/cargo-mutants/main/README.md,
https://raw.githubusercontent.com/nextest-rs/nextest/main/README.md.

Notes that are easy to get wrong:

- **Kani and Miri are nightly tools with partial support.** A proof harness is
  a small, stable piece of a crate; do not point them at the whole workspace
  and expect a number. Pick the invariant-bearing functions.
- **Stateright is the natural fit for this repository's own hard part.** The
  lease, the fence, and the reap are a small state machine with a real
  invariant ("a stale fence is refused"), and `check()` in a `#[test]` explores
  it exhaustively for a bound. It is also the honest way to satisfy "verified
  above the language level" for the broker itself, not just for the app.
- **`cargo-mutants --in-diff`** is what makes mutation testing affordable: it
  mutates only the changed code, which is exactly a task's surface.
- **`cargo-semver-checks` needs a baseline** (a git rev or a published crate).
  On `main` that is the previous merge; on a candidate it is the merge base. If
  the baseline is wrong the check is noise, and people turn it off.

## Three tiers, and why the split is the cost lever

```
T0  in the worker, per edit        < 2 min    fmt, clippy, in-diff tests, revert check
T1  the gate, merged tree          < 15 min   full suite, fast property tests, API diff,
                                              semver, deny, doc tests
T2  main, nightly, sharded         1–2 h      mutants in diff, Miri, Kani harnesses,
                                              long proptest, fuzz, exhaustive model check
```

From `01-workload.md`: T2 is ~90% of the machine cost of a tree. Moving it off
the per-candidate path is an **8x reduction in per-tree verification load at
unchanged throughput** —
larger than any hosting decision in `02-hosting.md`. And T2 spends **no tokens**,
so it is the workload that makes an idle box worth renting: it shards perfectly
across cores and needs no model.

A candidate bar the fleet could adopt today (the file is the target
repository's, and this is a proposal, not a change to the contract):

```sh
# .loom/bar — the gate runs this on the merged tree
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo nextest run --workspace --no-fail-fast
cargo test --doc
cargo deny check
cargo public-api diff origin/main..HEAD          # surface, not just behaviour
cargo semver-checks --baseline-rev origin/main
PROPTEST_CASES=64 cargo nextest run -E 'test(prop_)'
```

```sh
# .loom/bar.nightly — main, once a day, sharded, no network, no tokens
cargo mutants --in-diff origin/main --jobs "$(nproc)"
cargo +nightly miri test
cargo kani --harness 'verify_*'        # a curated set, not the workspace
PROPTEST_CASES=10000 cargo nextest run -E 'test(prop_)'
cargo fuzz run parse -- -max_total_time=600
```

Loom today reads exactly one `.loom/bar`. A second file is an engine change
worth proposing on its own: the gate stays fast and the slow evidence becomes a
separate run type with its own record, so a nightly failure is a finding rather
than a blocked queue.

## What a task must arrive with

If the work has to be verified above the language level, the task spec has to
say so, or the bar cannot check it. A checklist that maps onto the tiers:

| the task must state | checked by | tier |
|---|---|---|
| the invariant or behaviour in words | a test whose name says it | T0 |
| the property, not just an example | `proptest` with a shrinking case | T1 |
| the surface delta (new public items) | `cargo public-api diff` | T1 |
| the model or proof, where state or concurrency is touched | Stateright / Kani harness | T1–T2 |
| the evidence the test can fail | revert check | T1 |
| the test-strength result on the diff | `cargo-mutants --in-diff` | T2 |

That is also the answer to "the agents expand the surface area": a task that
adds a public item and does not say so is a task the gate can catch, because
the surface diff is cheap and the intent is not.

One practical consequence: the worker image must carry the tools. `cargo
nextest`, `cargo-mutants`, `cargo-public-api`, `cargo-semver-checks`,
`cargo-deny`, a nightly toolchain, Miri, and Kani with its CBMC dependency are
another 1–2 GB of image and a few minutes of build. That is a one-time cost per
image, and it belongs in `deploy/worker.Dockerfile`, not in the gate.

## The revert check, in one paragraph

For every task that claims a fix or a feature: take the test files from the
candidate, apply them to the **base** tree without the source changes, and run
them. They must fail. If they pass, the tests do not exercise the change, and
the task is not done no matter how green the suite is. It costs one build and
one test run (~2–5 minutes) and it is the cheapest defence against the specific
failure mode of an agent writing tests to match the code it just wrote. A
harness that does this is worth more than any single tool in the table.

## What this costs the fleet, in machine terms

| tier | what it costs | at 100 trees/day | shape |
|---|---|---|---|
| T0 | 2–4 min per tree, inside the worker's own build | **4–7 slot-hours** | parallel, free |
| T1 | ~12 min per landing, serial | **7–10 slot-hours** | one slot, and it is a real one |
| T2 | ~35 min per tree (mutants dominate) | **~58 slot-hours** | sharded across every core |

The 35 minutes of T2 is, by the repo's own numbers, ~90% of a *per-tree
verification run* (40 minutes with mutants, ~5 without). That is the 8x: the
same tree costs an eighth as much if the mutation run waits for the night. It
is also the reason an 8-core box earns its rent — T2 needs no model, shards
perfectly, and is the only workload that uses the machine at full width.

The gate being serial is the other half of the shape: 12 minutes per landing
means ~8 hours of one slot at 40 landings a day, which is a slot of its own,
not a thing four workers do in the gaps.
