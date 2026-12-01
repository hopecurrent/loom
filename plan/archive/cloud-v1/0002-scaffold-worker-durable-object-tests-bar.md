# 0002. Scaffold: Worker, Durable Object, tests, bar

Phase: 1 — foundations · depends on: none · size: M

## Goal

A deployable Worker with one Durable Object, TypeScript, vitest, biome, and a
`.loom/bar` for loom itself, so every later issue lands through the same loop it
builds.

## Definition of done

- [ ] `wrangler dev` serves `GET /health` and a DO round-trip (`storage.get/put`)
- [ ] `.loom/bar` runs `pnpm test`, `pnpm run check`, and `wrangler deploy --dry-run`
- [ ] CI workflow runs that bar on every PR, and the repo requires it
- [ ] `npm run test` is green with at least three tests, one of them a DO test

## Verification

the bar is the verification: a PR that breaks the DO test cannot merge; the CI run is the proof

## Non-goals

no GitHub App, no sandbox, no store schema beyond a probe key

## Surface delta

new: `wrangler.toml`, `src/worker.ts`, `src/do.ts`, `test/`, `.loom/bar`, `.github/workflows/bar.yml`
