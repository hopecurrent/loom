---
id: 0037-the-amended-line-passes-the-prose-check
blocked-by: []
budget: 1
touches: [plan/AMENDMENTS.md, LANES.md]
brief: plan/issues/0037-the-amended-line-passes-the-prose-check.md
resolves: []
size: S
---
# The Amended line passes the prose check

Accepted by the owner, 2026-12-03. Written by the principal.

`plan/AMENDMENTS.md` prescribes `Amended: NNNN-….md — what changed`, with a
space each side of the dash. The prose check refuses that dash
(`Google.EmDash`), so every issue an amendment touches fails the commit hook.
0033 wrote the line with no spaces, and the hook passed it.

## Seam

The amendment format and the prose check.

## What to build

- `plan/AMENDMENTS.md` prescribes `Amended: NNNN-….md—what changed`.
- `src/amendment.ts` looks only for the amendment's filename in an issue's
  first twelve lines, so it needs no change, and the lines already in
  `plan/issues/` stay valid.

## Definition of done

`./checks` exits 0. The prose check passes on the changed `plan/AMENDMENTS.md`.

## Verification

```sh
./checks
sh ../spec/vale/prose-check.sh main HEAD
```

## Non-goals

- Rewriting the `Amended:` lines that already exist.

## Surface delta

modified: `plan/AMENDMENTS.md`, `LANES.md`

## Size

S
