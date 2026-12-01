# Reference repositories

The code a worker should read before inventing the same thing. Shallow-cloned by
`clone-repos.sh` into `.repos/` (gitignored, never committed). The pin is the
commit the research looked at; a worker may go newer, but should say so.

| name | repository | pin | licence | why it is here |
|---|---|---|---|---|
| `sandbox-sdk` | cloudflare/sandbox-sdk | `61cac81` | NOASSERTION | the SDK loom's runner will call: start, exec, files, snapshots, R2 mounts |
| `containers` | cloudflare/containers | `a17055c` | Apache-2.0 | examples of Workers + containers, instance types, exec, Docker-in-Docker |
| `do-template` | cloudflare/durable-objects-template | `f30bcd7` | Apache-2.0 | the minimum shape of a Durable Object + SQLite + wrangler config |
| `agents-starter` | cloudflare/agents-starter | `4ea6a72` | MIT | a working Worker+DO+agent project; good for routing, alarms, RPC |
| `bors-ng` | bors-ng/bors-ng | `ca72579` | Apache-2.0 | the merge queue this gate is: batching, retest, "main never breaks" |
| `sccache` | mozilla/sccache | `b49981f` | Apache-2.0 | S3/R2 backend configuration, cache sizing, distributed mode |
| `cargo-mutants` | sourcefrog/cargo-mutants | `6c720ae` | MIT | `--in-diff`, per-mutant output, the nightly verification job |
| `stateright` | stateright/stateright | `ab8c8be` | MIT | model-checking the fence itself; `check()` inside a test |

Linked, not cloned (too large to carry):

- **kubernetes-sigs/prow.** Tide, the reference implementation of "queue is
  GitHub's, checker is yours": <https://github.com/kubernetes-sigs/prow>
- **zuul/zuul**: the origin of gating and speculative execution:
  <https://opendev.org/zuul/zuul>
- **OpenHands/OpenHands**: a full open source agent control plane; useful when
  comparing session shapes, too big to clone (704 MB):
  <https://github.com/OpenHands/OpenHands>
- **cloudflare/workers-sdk**: wrangler and the Workers runtime (use the npm
  package; clone only if debugging the platform).

## How to use them

```sh
./references/clone-repos.sh        # idempotent, shallow, into .repos/
ls .repos/sandbox-sdk/examples
```

A task that touches the sandbox runner should read
`.repos/sandbox-sdk` and `.repos/containers` before writing code. A task that
touches the queue should read `.repos/bors-ng`. A task that touches the cache
should read `.repos/sccache/docs/S3.md`.

The rule is the same one the issue gate enforces: **do not guess at an API that
is already implemented somewhere in this list.**
