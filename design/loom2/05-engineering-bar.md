# 05. The engineering bar

Status: accepted, 2026-12-05. Accepted by the owner.

The engineering bar is the design loom's gate. It is a set of deterministic
checks organized by dimension that validate a design proposal before it is
admitted. It is to the design loom what `.loom/checks` is to the code loom:
read from the canonical commit, run on the candidate, and only a passing
candidate is admitted.

## What the bar validates

A design proposal (an ADR, a seam contract, a spec change, a decomposition)
must satisfy every active dimension. A dimension is a set of rules. A rule is
a deterministic check — same proposal + same canonical base = same verdict.

## The dimensions

### Structural

What depends on what. Enforced at the architecture level, not the code level.

| rule | what it checks | how |
|---|---|---|
| `STRUCT-layer` | a component may depend only on components in allowed layers | read the allowed edges from a profile; compare to the proposal's imports/uses |
| `STRUCT-cycle` | no circular dependency between parts | traverse the dependency graph of the parts the proposal touches |
| `STRUCT-visibility` | a public item proposed in a crate must be reachable from an exported path | parse the proposal's surface delta; compare to the crate's re-exports |

### Interface

Every boundary is behind a contract.

| rule | what it checks | how |
|---|---|---|
| `IFACE-port` | every cross-crate dependency is behind a trait re-exported from a port crate | find every `use crate::concrete::Type` from outside the crate; report any that is concrete |
| `IFACE-seam` | every part's contract names invariants, illegal states with their mechanism, failure classes with their oracle, and non-goals | parse the seam contract; check for required sections |
| `IFACE-di` | every dependency that is stateful or I/O-bound is injectable (trait + constructor param or setter) | find fields of type `impl Service`; check that they are set through `new()` or `with_*()` |
| `IFACE-surface` | every new public item in the proposal names its invariant in a doc comment | parse the surface delta; check for `/// Invariant:` or equivalent |

### Measurability

Every runtime behavior can be observed.

| rule | what it checks | how |
|---|---|---|
| `MEASURE-tracing` | every public async function carries `#[tracing::instrument]` | parse declarations; check for attribute |
| `MEASURE-error` | every error type implements `Error` (or `std::error::Error`) | check impl blocks |
| `MEASURE-metrics` | every component that does I/O declares the metrics it emits | parse doc comments or a metrics block; check for at least one metric per I/O surface |
| `MEASURE-bench` | every new public function with a non-trivial algorithm has a benchmark file | find `benches/` entries or `#[bench]` for the functions named in the proposal |

### Performance

Every component states what it can do.

| rule | what it checks | how |
|---|---|---|
| `PERF-throughput` | every component declares its expected throughput (ops/s, MiB/s, or a bound) | parse doc comments or a perf block |
| `PERF-data-domain` | every component names the data volume it is designed for (records, bytes, shape) | parse doc comments or a data-domain block |
| `PERF-caching` | every component that does remote I/O declares its caching strategy | find `HttpClient`, `fetch()`, or network trait impls; check for a caching design in the proposal or the canonical base |

### Specification

Every design is traceable to a requirement.

| rule | what it checks | how |
|---|---|---|
| `SPEC-cite` | every requirement in the proposal names the spec ID it addresses | parse the proposal; find `REQ-*`, `INVARIANT-*`, or `GATE-*` patterns |
| `SPEC-exists` | every spec ID cited exists in the canonical base | read `specs/` at the canonical commit; check for the ID |
| `SPEC-coverage` | every new behavior in the proposal has a corresponding spec ID (or creates one) | parse the proposal's invariants; check that each cites or creates a spec ID |

## The bar file

The bar is a TOML file (or directory of files) at a known path, read from the
canonical commit:

```toml
# .loom/engineering-bar.toml

[structural]
layer_check = true
cycle_check = true
visibility_check = true

[interface]
port_check = true
seam_check = true
di_check = true
surface_check = true

[measurability]
tracing_check = true
error_check = true
metrics_check = true
bench_check = false  # not yet: benchmarks don't exist

[performance]
throughput_check = true
data_domain_check = true
caching_check = true

[specification]
cite_check = true
exists_check = true
coverage_check = true

[allowed_edges]
profile = "profiles/thread-flow.json"
```

The bar file is the deployment's. The checks are deterministic — they read the
codebase and produce findings. The bar file says which checks are active.

## How the gate runs the bar

The design loom's gate is `Canon.checksAt(canonicalCommit)` — the engineering bar
is read from the canonical commit, like `.loom/checks` is today. The gate then:

1. Reads the bar (which dimensions, which rules)
2. Reads the candidate (the design proposal's content)
3. Reads the canonical base (for comparison: specs, seam contracts, allowed
   edges)
4. Runs each active rule against the candidate
5. Returns a verdict: `passed` (all rules pass) or `rejected` with the failing
   rules named

## What the bar is not

It is not a quality score. It is a gate — a binary verdict. A proposal either
passes or it doesn't. A proposal that passes is not "good"; it is "not
obviously wrong by the rules the bar encodes."

It is not an advisor. The bar says "this proposal does not declare a caching
strategy where one is required." It does not say which caching strategy to use.
That is the decider model's job, inside the Runner.

It is not static. The bar evolves. The bar file is at the canonical commit; a
change to the bar is itself a design proposal that goes through the bar. A
proposal that changes the bar must pass the current bar first.

## The relationship to the principal

The principal's gap-finding passes (edges, seams, coverage, guardrails) are the
same checks, run on the whole tree rather than on a single proposal. The
engineering bar runs the same checks on a candidate — the delta between the
canonical base and the proposed change.

The difference is scope:

- The principal runs all passes on the whole tree and produces findings
- The bar runs active rules on the candidate's delta and produces a verdict

A finding from the principal becomes a design proposal. The proposal becomes a
candidate. The bar validates the candidate. If the bar passes, the proposal
is admitted and the finding is resolved.

## The one rule the bar does not enforce

Whether the design is *correct*. The bar enforces form (is the interface behind
a trait?), traceability (does it cite a spec?), and measurability (does it
declare its throughput?). It does not enforce that the declared throughput of
50,000 ops/s is achievable — that is proven by the code loom's gate, when the
implementation is admitted and the benchmark runs.

The bar is the design-level contract. The code-level proof comes later.
