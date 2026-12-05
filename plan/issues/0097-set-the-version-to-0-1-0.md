---
id: 0097-set-the-version-to-0-1-0
blocked-by: []
budget: 1
touches: [package.json, package-lock.json, src/version.ts, GETTING-STARTED.md, test/version.test.ts]
brief: plan/issues/0097-set-the-version-to-0-1-0.md
resolves: []
approved: 2026-12-04
size: S
---
# Set loom's version to 0.1.0

Accepted by the owner, 2026-12-04. Written by the principal.

## Problem

The owner wants a first release, tagged `v0.1.0`. `loom version` prints `loom 0.0.1`, so a released copy would report the wrong version.

## Seam

The version number of the Node program. The Rust crates under `crates/` keep their own version.

## What to build

- `src/version.ts` exports `VERSION = "0.1.0"`.
- `package.json` has `"version": "0.1.0"`.
- `package-lock.json` has `"version": "0.1.0"` in the two entries that name this package. Those are the top-level entry and the entry under `packages` with the empty name. Every other line of the lock file stays as it stands.
- `GETTING-STARTED.md` shows `loom 0.1.0` in its example of `./bin/loom version`.

## Definition of done

`./checks` exits 0. A test asserts that `VERSION` equals the `version` field of `package.json`. Add the case to the existing test file for the version when one exists, or add `test/version.test.ts`. The case fails on the base when it also asserts the value `0.1.0`.

## Verification

```sh
./checks
./bin/loom version
./bin/loom issue check plan/issues/0097-set-the-version-to-0-1-0.md
```

## Non-goals

- `Cargo.toml`, `Cargo.lock`, and anything under `crates/`.
- Running `npm install` or changing any dependency.
- A git tag. The principal makes the tag.
- Editing `LANES.md`.

## Surface delta

modified: `package.json`, `package-lock.json`, `src/version.ts`, `GETTING-STARTED.md`

added: a test case for the version

## Size

S
