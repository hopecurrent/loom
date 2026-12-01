# Scope: the development loop is Linux/web

Status: 2026-11-29. Answers: **if the fleet only builds the web target, what
leaves, what stays, and what gets cheaper or riskier?**

## The split

| | development loop (the fleet) | release (not the fleet) |
|---|---|---|
| target | Rust core + web frontend, Linux x86 | Tauri desktop, iOS/Android SDKs, signing, notarisation |
| frequency | every task, every session | on a release, by hand |
| machine | the fleet (box, sandbox, whatever `02-hosting.md` picks) | one Mac, mostly idle |
| cost | per session, small | bursty and large, but rare |
| the bar | complete for Linux/web | the Mac's own checks |

Decision 0002 already says Apple lives on the release path. This narrows it
further: **no Tauri link, no iOS SDK, no signing, no macOS in the fleet at all.**
The before/after for the worker image is large.

## What leaves the image

| gone | why it was there | saved |
|---|---|---|
| `webkit2gtk-4.1`, `libgtk-3`, `libayatana-appindicator3`, `librsvg`, `patchelf` | linking the Tauri desktop shell | ~1–1.5 GB |
| `xvfb` + a browser | driving a desktop webview in tests | ~0.5–1 GB |
| the `tauri` crate's link step | the reason a Rust link needed 12 GiB | ~2–4 GB of target dir |
| signing keys, notarisation tooling | never in a worker anyway | — |

## What stays, and what the numbers become

| item | before (Tauri in scope) | now (web only) |
|---|---|---|
| image | 4–6 GB | **2.5–3.5 GB** (+0.8 GB if a browser E2E runs in the same image) |
| target dir, `debug=0` | 8–12 GB | **3–6 GB** |
| repo | 1–2 GB | 1–2 GB |
| **total on disk** | 12–18 GB | **7–12 GB** |
| RAM per slot | 8–12 GiB | **6–8 GiB** |
| 20 GB ceiling (Cloudflare) | tight | **comfortable** |
| 12 GB disk (Cloudflare `standard-2`) | out | tight but possible; `standard-3` (16 GB) is the pick |

So the constraint you were worried about mostly evaporates. What does not change
is the CPU: a Rust build and its tests are still the clock, and the verification
tools still outweigh the agent.

## What it does to the substrate choice

- **Cloudflare** becomes the comfortable option rather than the tight one:
  `standard-3` (2 vCPU / 8 GiB / 16 GB) fits image + repo + a 6 GB target dir.
- **E2B comes back into play.** Its published ceiling is 2–8 vCPU and 8 GiB, which
  a web-only Rust core now fits. The blocker moves from memory to price: Hobby is
  free credits but caps a session at 1 hour and 10 concurrent sandboxes; Pro is
  $150/month. For a session of 40-minute tasks, 1 hour is *just* enough and the
  retry case is not — so E2B is a trial, not a base.
- **Fly** stays the best per-second shape (volume + stopped-machine billing).
- **The box** gets cheaper to serve: 8 slots instead of 5 on the same AX41, at
  6–8 GiB each.

## What gets riskier

One thing, and it is worth naming: **a change that breaks the desktop shell or an
Apple target is not caught at merge.** The gate can only test what the fleet can
build. Three mitigations, in order of cost:

1. **Say so in the record.** The landing record already names the tree and the
   checks; it should also name the **targets** those checks covered. "Landed,
   tested on Linux/web; Apple not tested" is an honest claim and a false sense of
   safety is the alternative.
2. **Keep the platform code behind `cfg` and keep it compiling** where possible:
   `cargo check --workspace` on Linux still type-checks non-Apple `cfg` paths,
   and a `#[cfg(target_os = "macos")]` block that never compiles is the failure
   mode to watch.
3. **A Mac check on every release candidate**, not on every merge (decision
   0002's own remedy).

## What this means for the product question

"Run this locally eventually" is compatible with the design: a worker is a
command in a prepared checkout, so a local machine is just another substrate. The
scope decision now, and the local substrate later, are the same code path with a
different `AGENT_CMD` and a different place to put the worktree.

## The one-line version

Dropping Tauri from the dev loop cuts the image in half, the target dir by half
again, and the 20 GB question with it; it moves one risk — Apple correctness —
to the release path, where decision 0002 already put it.
