---
id: 0104-add-an-agent-command-that-runs-the-job-on-github
blocked-by: [0103-add-a-workflow-that-runs-one-job]
budget: 1
touches: [deploy/agent-github.sh, deploy/README.md, specs/03-isolation.md, test/agent-github.test.ts]
brief: plan/issues/0104-add-an-agent-command-that-runs-the-job-on-github.md
resolves: []
approved: 2026-12-05
size: S
---
# Add an agent command that runs the job on GitHub

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

Loom can start an agent only on the machine that runs the loom worker. The workflow `deploy/github/loom-job.yml` can run one job on a GitHub runner, and nothing in loom starts it.

## Cause

Loom starts an agent through one command, named in `AGENT_CMD`, with three arguments: the worktree, the task file, and the log file (`src/runner.ts:693`). Every script in `deploy/` that fits this interface runs the agent on the local machine.

## Seam

One new script, `deploy/agent-github.sh`, with the same three arguments. No source file under `src/` changes. The loom worker still claims the job, holds its lease, and reports its result.

## What to build

`deploy/agent-github.sh TREE TASK LOG` reads these settings from its environment:

| setting | meaning | when absent |
|---|---|---|
| `LOOM_JOB_ID` | the job's id | exit 2 with a line that names the setting |
| `LOOM_MODEL` | the model for the run | exit 2 |
| `LOOM_THINKING` | the thinking level | `off` |
| `LOOM_GH_BIN` | the GitHub command line program | `gh` |
| `LOOM_GH_WORKFLOW` | the workflow's filename | `loom-job.yml` |
| `LOOM_GH_POLL_SECONDS` | the wait between two status requests | `20` |
| `LOOM_USAGE_FILE` | where usage lines go | `/dev/null` |

The script runs every `gh` command inside the worktree, so that `gh` uses the worktree's repository. It does these steps in order:

1. It reads the worktree's current commit as the base, and the task file's path relative to the worktree.
2. It starts the workflow with `gh workflow run`, with the inputs `job`, `base`, `task`, `model`, and `thinking`.
3. It finds the run whose name is `loom <job id>` with `gh run list`. It asks again every 5 seconds for up to 60 seconds. When it finds no run, it exits 1 with a line that names the job.
4. It asks for the run's status with `gh run view`, once every `LOOM_GH_POLL_SECONDS`, until the status is `completed`.
5. It downloads the artifact `loom-<job id>` with `gh run download`. It appends the lines of `usage.jsonl` to the usage file and the content of `agent.log` to the log file. A missing artifact is not an error. The script writes one line about it to the log file.
6. When the run's conclusion is `success`, it fetches the branch `job/<job id>` from `origin` and moves the worktree's branch to that commit with a fast-forward merge. It exits 0.
7. For any other conclusion, it exits 1 with a line that names the conclusion and the run's URL.

When the script receives `SIGTERM` or `SIGINT`, it cancels the run with `gh run cancel`, does step 5, and exits 143.

`specs/03-isolation.md` gains the rule `ISO-github-agent`: the command that runs a job on GitHub brings back the job's branch, its usage lines, and its log, and a stop cancels the remote run.

`deploy/README.md` describes the script, its settings, and what it needs: the `gh` program signed in, and the workflow present in `.github/workflows/` on GitHub.

## Definition of done

`./checks` exits 0. `test/agent-github.test.ts` is the one test file for `ISO-github-agent`. A stand-in `gh` program, named in `LOOM_GH_BIN`, records each call, and answers from prepared files. Each case uses a temporary remote, a temporary worktree, and a poll wait of 0 seconds. The file has seven cases:

1. A successful run leaves the worktree's branch at the commit of `job/<job id>` on the remote, and the script exits 0. This case fails on the base.
2. The stand-in receives the five inputs with the right values.
3. The usage lines from the artifact are in the usage file, and the artifact's log text is in the log file.
4. A run with the conclusion `failure` gives exit status 1, the line names the conclusion, and the worktree's branch does not move.
5. When no run appears, the script exits 1 and names the job.
6. A `SIGTERM` during step 4 makes the stand-in receive `run cancel`, and the script exits 143 with the usage lines in the usage file.
7. A missing `LOOM_JOB_ID` and a missing `LOOM_MODEL` each give exit status 2 and name the setting.

The test removes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_PREFIX` from the environment that it gives to git, as `test/approved.test.ts` does.

## Verification

```sh
./checks
node --test test/agent-github.test.ts
./bin/loom issue check plan/issues/0104-add-an-agent-command-that-runs-the-job-on-github.md
```

## Non-goals

- Usage lines during the run. They arrive when the run ends, so loom's limit for one run cannot stop a run on GitHub part way. The workflow's 30-minute limit and the provider's limit on the key bound the cost.
- Any change to the workflow file.
- Any change to the loom worker or to `src/`.
- Editing `LANES.md`.

## Surface delta

added: `deploy/agent-github.sh`, `test/agent-github.test.ts`, `ISO-github-agent`

modified: `deploy/README.md`, `specs/03-isolation.md`

## Size

S
