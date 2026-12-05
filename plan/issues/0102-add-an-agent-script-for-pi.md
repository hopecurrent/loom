---
id: 0102-add-an-agent-script-for-pi
blocked-by: []
budget: 1
touches: [deploy/agent-pi.sh, deploy/agent-settings.json, deploy/README.md, specs/03-isolation.md, test/agent-pi.test.ts]
brief: plan/issues/0102-add-an-agent-script-for-pi.md
resolves: []
approved: 2026-12-05
size: S
---
# Add an agent script that starts the pi agent

Accepted by the owner, 2026-12-05. Written by the principal.

## Problem

The repository holds no script that starts the pi coding agent. The script that does the work today is an untracked file on one laptop. It names that laptop's paths, and it depends on the macOS sandbox command. No other machine can run a job.

## Cause

Loom starts an agent through one command, named in `AGENT_CMD`, with three arguments: the worktree, the task file, and the log file (`src/runner.ts:693`). The repository has two such scripts. `deploy/agent.sh` runs any program named in `LOOM_AGENT_BIN` and expects that program to print usage lines itself. `deploy/agent-container.sh` starts a container. Neither one knows the pi agent's options or its output format.

## Seam

One new script, `deploy/agent-pi.sh`, with the same three arguments as `deploy/agent.sh`. No source file under `src/` changes.

## What to build

`deploy/agent-pi.sh TREE TASK LOG` reads these settings from its environment:

| setting | meaning | when absent |
|---|---|---|
| `LOOM_MODEL` | the model for the run | exit 2 with a line that names the setting |
| `LOOM_THINKING` | the thinking level | `off` |
| `LOOM_AGENT_DIR` | the directory that holds `auth.json` and `settings.json` | exit 2 |
| `LOOM_AGENT_RULES` | the rules file given to the agent | exit 2 |
| `LOOM_PI_BIN` | the pi program | `pi` |
| `LOOM_USAGE_FILE` | where usage lines go | `/dev/null` |

The script does these steps in order:

1. It exits 2 when it cannot read `auth.json` in `LOOM_AGENT_DIR`. It never prints the content of that file.
2. It builds the prompt from the four sentences below, a blank line, and then the text of the task file.
3. It changes to the worktree and sets `core.hooksPath` to `.githooks`.
4. It runs the pi program with these arguments: `-p --mode json --model <model> --thinking <level> --agent-dir <dir> --append-system-prompt <rules file> -- <prompt>`. The agent's error output goes to the log file.
5. It reads the agent's output one line at a time. Each line is one JSON object.
6. It exits with the agent's exit status. When the script receives `SIGTERM` or `SIGINT`, it sends the same signal to the agent and exits when the agent has ended.

The four sentences of the prompt:

```
You are one worker in a worktree of this repository.
Implement the brief below. Commit your work on the current branch in one commit, and do not push or merge.
Do not make a branch, and do not switch to another one.
The bar is ./checks; run it and iterate until it passes.
```

For each output line whose `type` is `message_end` and whose `message.role` is `assistant`, the script does two things before it reads the next line:

- It appends the text blocks of `message.content` to the log file.
- When `message.usage` exists, it appends one line to the usage file: `{"model","input","output","cacheRead","cacheWrite"}`. The four counts come from `message.usage`, with 0 for a missing count. The model is `message.responseModel`, or `message.model` when the first is absent. The script removes the provider name and the slash from the start of the model.

The script ignores every other line, and every line that is not JSON.

`deploy/agent-settings.json` is a new file with this content. It holds no secret.

```json
{
  "defaultProvider": "openrouter",
  "defaultModel": "deepseek/deepseek-v4.1-flash-1017",
  "transport": "auto",
  "theme": "system"
}
```

`specs/03-isolation.md` gains the rule `ISO-agent-script`: the script that starts the agent names no path outside its arguments and its settings, and it never prints a credential.

`deploy/README.md` describes the script and its settings.

## Definition of done

`./checks` exits 0. `test/agent-pi.test.ts` is the one test file for `ISO-agent-script`. A stand-in pi program, named in `LOOM_PI_BIN`, records its arguments, and prints prepared JSON lines. The file has seven cases:

1. Two assistant replies with usage give two usage lines with the right counts, and the model has no provider name. This case fails on the base.
2. The text of each reply is in the log file.
3. The stand-in receives the arguments of step 4, in that order, and the prompt starts with the four sentences and ends with the task's text.
4. A missing `LOOM_MODEL`, a missing `LOOM_AGENT_DIR`, and a missing `LOOM_AGENT_RULES` each give exit status 2 and name the setting.
5. The script exits with the stand-in's exit status, tested with status 3.
6. A `SIGTERM` to the script ends the stand-in, and the usage lines written before the signal are still in the usage file.
7. With a known string in `auth.json`, that string appears in neither the log file nor the script's output.

## Verification

```sh
./checks
node --test test/agent-pi.test.ts
./bin/loom issue check plan/issues/0102-add-an-agent-script-for-pi.md
```

## Non-goals

- A sandbox or a container around the agent. The machine that runs the script provides the isolation.
- Any change to `deploy/agent.sh` or `deploy/agent-container.sh`.
- Installing the pi program.
- Editing `LANES.md`.

## Surface delta

added: `deploy/agent-pi.sh`, `deploy/agent-settings.json`, `test/agent-pi.test.ts`, `ISO-agent-script`

modified: `deploy/README.md`, `specs/03-isolation.md`

## Size

S
