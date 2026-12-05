---
id: 0103-add-a-workflow-that-runs-one-job
blocked-by: [0102-add-an-agent-script-for-pi]
budget: 1
touches: [deploy/github/loom-job.yml, deploy/README.md, specs/03-isolation.md, test/github-job-workflow.test.ts]
brief: plan/issues/0103-add-a-workflow-that-runs-one-job.md
resolves: []
approved: 2026-12-05
size: S
---
# Add a workflow that runs one job on a GitHub runner

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

Every agent run uses the owner's laptop. The owner wants the runs on GitHub's machines. GitHub can run a job only from a workflow file, and loom has none for this purpose.

## Cause

Loom's one workflow, `.github/workflows/checks.yml`, runs the checks on a pull request. Nothing starts an agent on a GitHub runner.

## Seam

One new file, `deploy/github/loom-job.yml`. The file is a complete workflow. It lives under `deploy/` because loom's gate refuses a branch that changes `.github/workflows/`. A person copies the file into `.github/workflows/` after this issue lands. That copy is not part of this issue.

## What to build

The workflow has these properties:

- **Trigger.** `workflow_dispatch` only, with five inputs: `job`, `base`, `task`, `model`, and `thinking`. It has no other trigger.
- **Name of a run.** `run-name` is `loom <job>`, so that a caller can find the run by the job's id.
- **Machine and limit.** `runs-on: ubuntu-latest` and `timeout-minutes: 30`.
- **Permissions.** `contents: write` and nothing else.

The steps, in order:

1. Check out this repository at the commit in `base`, with `persist-credentials: false`. The agent then has no token in its git settings.
2. Check out `hopecurrent/spec` into the directory `spec`.
3. Set up Node 24, run `npm ci`, and install the pi agent with `npm install -g @earendil-works/pi-coding-agent@<version>`. The version equals `PI_VERSION` in `deploy/worker.Dockerfile`. The package name differs from the one in that file on purpose. The name in that file does not exist on npm at that version.
4. Create the directory `$RUNNER_TEMP/agent`. Write the secret `LOOM_AGENT_AUTH` to `auth.json` in it, with file mode 600. Copy `deploy/agent-settings.json` to `settings.json` in it. The step passes the secret through an environment variable and a `printf` to the file. The secret never appears in a command line.
5. Set the git author and committer to `flax <flax@bots.noreply.github.com>`, and create the branch `job/<job>` at `base`.
6. Run `deploy/agent-pi.sh . <task> $RUNNER_TEMP/agent.log`. The step sets `LOOM_MODEL` and `LOOM_THINKING` from the inputs, `LOOM_AGENT_DIR` to the directory of step 4, `LOOM_AGENT_RULES` to `spec/tools/AGENT-RULES.md`, and `LOOM_USAGE_FILE` to `$RUNNER_TEMP/usage.jsonl`. This step gets no token.
7. Push `job/<job>` to this repository, and push nothing else. This step uses the workflow's token. It runs when step 6 succeeded.
8. Upload `usage.jsonl` and `agent.log` as one artifact named `loom-<job>`. This step runs whether step 6 succeeded or failed.

The workflow's result is the result of step 6.

`specs/03-isolation.md` gains the rule `ISO-github-job`: on a GitHub runner the agent's step holds no token for the repository, and the workflow pushes only `job/<job>`.

`deploy/README.md` describes the workflow, the secret `LOOM_AGENT_AUTH`, and the copy into `.github/workflows/`. It states that `main` must be a protected branch before the copy, because the workflow's token can write to any branch that has no protection (`ISO-nomain`).

## Definition of done

`./checks` exits 0. `test/github-job-workflow.test.ts` is the one test file for `ISO-github-job`. The test reads `deploy/github/loom-job.yml` as text. It has six cases:

1. The file exists, and its only trigger is `workflow_dispatch` with the five inputs. This case fails on the base.
2. The permissions are `contents: write` and nothing else.
3. The checkout of this repository sets `persist-credentials: false`.
4. The step that runs `deploy/agent-pi.sh` names no secret and no token.
5. The pi version in the file equals `PI_VERSION` in `deploy/worker.Dockerfile`.
6. The only `git push` in the file names `job/` and the `job` input.

## Verification

```sh
./checks
node --test test/github-job-workflow.test.ts
./bin/loom issue check plan/issues/0103-add-a-workflow-that-runs-one-job.md
```

## Non-goals

- Any file under `.github/workflows/`.
- Correcting the package name in `deploy/worker.Dockerfile`.
- Running the checks for a pull request. `.github/workflows/checks.yml` does that.
- A limit on spending during the run. The run ends at 30 minutes, and the provider's limit on the key bounds the cost.
- Starting the workflow from loom. Issue 0104 does that.
- Editing `LANES.md`.

## Surface delta

added: `deploy/github/loom-job.yml`, `test/github-job-workflow.test.ts`, `ISO-github-job`

modified: `deploy/README.md`, `specs/03-isolation.md`

## Size

S
