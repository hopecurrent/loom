# Identity: who the bot is on GitHub

Status: 2026-11-29. Two questions, two answers: GitHub has no *bot account type*,
and an agent cannot create one. The shape that avoids both is a GitHub App.

## What GitHub actually offers

| shape | what it is | `[bot]`? | login / 2FA | profile | good for |
|---|---|---|---|---|---|
| **machine user** | an ordinary user account operated by software | no | **yes, 2FA required** if the org enforces it | yes | a face, a bio, a handle people can @ |
| **GitHub App** | a first-class app identity; JWT → installation token | **yes, `flax[bot]`** | **no login, no 2FA** | no | pushing, opening PRs, posting checks, acting unattended |
| **deploy key** | an SSH key on one repository | no | none | no | push-only access to one repo |
| **fine-grained PAT** | a token tied to a *user* | no | inherits that user's 2FA | no | short-lived scripts |

GitHub has no "bot" checkbox on a user account. `flax[bot]` is what an App looks
like; `flaxbot` as a username is just a person-shaped account that happens to be
automated.

## Why an agent cannot create either

- **An account** needs an email inbox, a human verification step, and acceptance
  of the terms by a person who is responsible for it. That is the owner's act,
  not the agent's.
- **An App** is created from an owner session in the org, or through the App
  Manifest flow. A URL the owner opens and approves. The agent can prepare the
  manifest and the permissions; the owner clicks twice.

## What we chose: no App for now

The App is not needed to build loom. Pushes go over the owner's SSH key and
commits are authored `flax <flax@bots.noreply.github.com>`, so attribution is
already right and no bot login exists anywhere. The App becomes useful only when
a check must come from an app rather than from the PR's own YAML (0012), and
that is deferred with the rest of the public-repo hardening (0013).

If it is ever needed, the manifest flow is the way (the tooling was written and
removed); the permissions are the table above.

