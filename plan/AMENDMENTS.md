# Amendments

An accepted issue is a baseline. Acceptance is what gives it standing, so a later
change does not edit the issue: it lands as a dated amendment that names the
issue and states what moved. The rule is `doc-newer-supersedes-and-says-so`
(`spec/WORKING.md`), and a deferral is a waiver with an owner and an expiry.

## One file per changed truth

`plan/amendments/NNNN-YYYY-MM-DD-<slug>.md`, with front matter:

```yaml
---
affects: [0011]
owner: the owner
expires: 0011
status: applied
---
```

- `affects` names the issues whose text this changes. One or more.
- `owner` answers for the deferral. No owner, no deferral.
- `expires` is a lane id the deferral waits on, or a date, `YYYY-MM-DD`.
- `status` is `applied` while the amendment governs, and `closed` once the issue
  text has caught up.

## Three parts, in this order

- `## What the tree said` holds the old claim, quoted, with its `file:line`. A
  paraphrase loses the words you replace.
- `## What it says now` holds the new claim, in the same terms.
- `## What each issue does` holds one line per affected issue: "nothing; this
  governs the cost clause" in most cases, and the step itself when the issue
  must act.

## The issue says so at its top

Each affected issue gains one line among its first twelve:
`Amended: NNNN-….md — what changed`. One line, never a rewrite, so the reader of
the issue meets the delta where the old truth sits.

## The check

`./bin/loom amendment check plan/amendments/*.md` runs in `./checks` and refuses:

- no front matter, no `owner`, no `expires`, or no `affects`
- a missing part
- an `affects` id with no issue file
- an issue that does not name the amendment in its first twelve lines
- a `status: applied` amendment whose date has passed, or a lane that reached `done`

`status: closed` is history. The expiry no longer binds, and the file stays as
the record of the change.
