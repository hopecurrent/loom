---
id: 0043-loom-lands-loom
blocked-by: []
budget: 1
touches: [plan/PROTOCOL.md, AGENTS.md, GETTING-STARTED.md, test/land-checkout.test.ts, LANES.md]
brief: plan/issues/0043-loom-lands-loom.md
resolves: []
size: S
---
# Loom lands loom

Accepted by the owner, 2026-12-03. Written by the principal.

`plan/PROTOCOL.md` holds the owner's word of 1 Dec: development lands by hand
until 0011 measures the loop and 0012 runs loom's own issues. 0011 measured it,
and `0025b` and `0028b` landed through `loom land`. The owner's word of 3 Dec
replaces the rule: "loom shouldn't be barred".

One mechanical fault remains. Loom's clone pushes `main` to the primary
checkout, which has `main` checked out, and git refuses that push by default.

## Seam

The lander and the checkout it pushes to.

## What to build

- `plan/PROTOCOL.md`, section "While this repository grows", states the new
  rule with its date and the owner's words. Loom's own lanes land through the
  gate. A change to `checks`, `.loom/` or `.github/workflows/` still lands by
  hand, because the lander refuses a candidate that edits its own policy.
- `AGENTS.md` drops "not on this repository while it grows" from the `land`
  line.
- `GETTING-STARTED.md` says that a checkout the lander pushes to sets
  `receive.denyCurrentBranch` to `updateInstead`, and why.
- `test/land-checkout.test.ts` lands a green branch into a remote that has
  `main` checked out with that setting. It asserts that `main` moved and that
  the remote's working tree holds the new file. A second case, without the
  setting, asserts the refusal `push-refused`.

## Definition of done

`./checks` exits 0. `test/land-checkout.test.ts` passes. The prose check passes
on the three changed docs.

## Verification

```sh
./checks
node --test test/land-checkout.test.ts
./bin/loom issue check plan/issues/0043-loom-lands-loom.md
```

## Non-goals

- Setting the option on the owner's checkout. The principal did that on 3 Dec.
- Pushing `main` to GitHub.
- Closing lane 0012.

## Surface delta

added: `test/land-checkout.test.ts`

modified: `plan/PROTOCOL.md`, `AGENTS.md`, `GETTING-STARTED.md`, `LANES.md`

## Size

S
