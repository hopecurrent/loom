// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The forge on GitHub: `gh` for the pull request, and git for the branch.
 *
 * The local adapter pushes the branch and lands it itself. This one pushes the
 * branch and opens a pull request, so the site's own review and checks run on
 * the candidate. Two of the three forge questions are answered here: `submit`
 * pushes and opens at most one pull request, and `remove` deletes the branch.
 * `land` is the third, and the site's landing path is still to come; until then
 * it refuses by name rather than reporting a landing that did not happen.
 *
 * The commands run by name, from the environment the caller hands over, so a
 * test puts a stand-in `gh` and `git` first on `PATH` and reads what they were
 * asked to do.
 */

import { spawnSync } from "node:child_process";
import type { Candidate, Forge, LandOutcome } from "./forge.ts";

export interface GitHubForgeOptions {
  env?: NodeJS.ProcessEnv;
}

/** Variables that point git at another repository; a push must not inherit them. */
const REPO_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_QUARANTINE_PATH",
];

function cleanEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, GIT_TERMINAL_PROMPT: "0" };
  for (const name of REPO_ENV) delete env[name];
  return env;
}

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Ran {
  const ran = spawnSync(command, args, { encoding: "utf8", env });
  return {
    status: ran.status,
    stdout: ran.stdout ?? "",
    stderr: ran.stderr ?? "",
    ...(ran.error === undefined ? {} : { error: ran.error }),
  };
}

function why(ran: Ran): string {
  const said = ran.error?.message ?? (ran.stderr.trim() || `exit ${ran.status ?? "none"}`);
  return said.split("\n")[0] ?? said;
}

/**
 * Whether `gh pr list --json number` named any open pull request. The list is
 * already filtered by `--head`, so a non-empty one is this branch's.
 */
function hasOpenPullRequest(ran: Ran): boolean {
  const said = ran.stdout.trim();
  if (said === "" || said === "[]") return false;
  try {
    const listed: unknown = JSON.parse(said);
    if (Array.isArray(listed)) return listed.length > 0;
  } catch {
    // Not JSON: a stand-in or an older `gh` prints one entry a line.
  }
  return true;
}

/** The forge on GitHub: a pushed branch, one pull request, no second one. */
export class GitHubForge implements Forge {
  private readonly options: GitHubForgeOptions;

  constructor(options: GitHubForgeOptions = {}) {
    this.options = options;
  }

  private env(): NodeJS.ProcessEnv {
    return cleanEnv(this.options.env ?? process.env);
  }

  async submit(candidate: Candidate): Promise<void> {
    const env = this.env();
    const remote = candidate.remote ?? "origin";
    const base = candidate.base ?? "main";
    const branch = candidate.branch;

    const pushed = run(
      "git",
      ["-C", candidate.repo, "push", "--quiet", remote, `refs/heads/${branch}:refs/heads/${branch}`],
      env,
    );
    if (pushed.error !== undefined || pushed.status !== 0) {
      throw new Error(`the branch ${branch} was not pushed: ${why(pushed)}`);
    }

    // The open pull request is asked about first: a second `gh pr create` on a
    // branch that already has one is a second pull request for one candidate.
    const opened = run(
      "gh",
      ["pr", "list", "--head", branch, "--state", "open", "--json", "number"],
      { ...env, GH_PROMPT_DISABLED: "1" },
    );
    if (opened.error === undefined && opened.status === 0) {
      if (hasOpenPullRequest(opened)) return;
    } else if (opened.error !== undefined) {
      throw new Error(`the open pull requests for ${branch} were not read: ${why(opened)}`);
    }

    const created = run(
      "gh",
      [
        "pr",
        "create",
        "--head",
        branch,
        "--base",
        base,
        "--title",
        `Land ${branch}`,
        "--body",
        `The candidate ${branch}, offered by loom. The gate lands the tree it tested; this pull request is where the site's checks run on it.`,
      ],
      { ...env, GH_PROMPT_DISABLED: "1" },
    );
    if (created.error !== undefined || created.status !== 0) {
      // A pull request opened between the list and the create is not a second
      // one: the site refused the create because it already had an open one.
      if (/already exists/i.test(created.stderr) && !created.error) return;
      throw new Error(`the pull request for ${branch} was not opened: ${why(created)}`);
    }
  }

  async remove(candidate: Candidate): Promise<void> {
    const env = this.env();
    const remote = candidate.remote ?? "origin";
    const branch = candidate.branch;
    const deleted = run("git", ["-C", candidate.repo, "push", "--quiet", remote, `:refs/heads/${branch}`], env);
    if (deleted.error === undefined && deleted.status === 0) return;
    // A branch the remote never held is already deleted, and a second tick that
    // asks for it after the first one deleted it is not a refusal.
    const there = run(
      "git",
      ["-C", candidate.repo, "ls-remote", "--heads", remote, `refs/heads/${branch}`],
      env,
    );
    if (there.error === undefined && there.status === 0 && there.stdout.trim() === "") return;
    throw new Error(`the branch ${branch} was not removed: ${why(deleted)}`);
  }

  async land(candidate: Candidate): Promise<LandOutcome> {
    throw new Error(`the GitHub forge does not land ${candidate.branch} yet: land is 0094`);
  }
}
