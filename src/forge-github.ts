// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The forge on GitHub: `gh` for the pull request, and git for the branch.
 *
 * The local adapter pushes the branch and lands it itself. This one pushes the
 * branch and opens a pull request, so the site's own review and checks run on
 * the candidate. `submit` pushes and opens at most one pull request, `remove`
 * deletes the branch, and `land` reads the pull request's verdict: it refuses a
 * policy diff without asking the site, arms auto-merge, and then answers with
 * whichever of "merged", "refused" and "not yet" the pull request is in.
 *
 * "Not yet" is the answer the local adapter never gives. GitHub's check takes
 * minutes and a tick is one pass, so a pull request still being checked is
 * `pending`, not a refusal: the caller writes nothing and asks again next tick.
 *
 * The commands run by name, from the environment the caller hands over, so a
 * test puts a stand-in `gh` and `git` first on `PATH` and reads what they were
 * asked to do.
 */

import { spawnSync } from "node:child_process";
import type { Candidate, Forge, LandOutcome } from "./forge.ts";
import { approvalsChanged, policyTouched } from "./land.ts";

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

  /**
   * Take the pull request to a verdict, or answer that it has none yet.
   *
   * The policy diff is refused here, before the site is asked to merge: a
   * candidate that changes the checks, the workflows, or an `approved:` line
   * never has auto-merge armed. The two checks are the lander's own
   * (`src/land.ts`), read against the remote's base and the branch the caller
   * names, so the answer does not depend on a local checkout being current.
   */
  async land(candidate: Candidate): Promise<LandOutcome> {
    const env = this.env();
    const remote = candidate.remote ?? "origin";
    const base = candidate.base ?? "main";
    const branch = candidate.branch;

    const fetched = run("git", ["-C", candidate.repo, "fetch", "--quiet", remote], env);
    if (fetched.error !== undefined || fetched.status !== 0) {
      throw new Error(`the ${remote} of ${candidate.repo} was not fetched: ${why(fetched)}`);
    }
    const baseCommit = `refs/remotes/${remote}/${base}`;
    const head = `refs/remotes/${remote}/${branch}`;

    const policy = policyDiff(candidate.repo, baseCommit, head);
    if (policy !== undefined) return policy;

    const armed = run("gh", ["pr", "merge", branch, "--auto", "--rebase"], {
      ...env,
      GH_PROMPT_DISABLED: "1",
    });
    if (armed.error !== undefined) {
      throw new Error(`the pull request for ${branch} was not armed: ${why(armed)}`);
    }
    if (armed.status !== 0 && !/already|enabled|armed/i.test(armed.stderr)) {
      throw new Error(`the pull request for ${branch} was not armed: ${why(armed)}`);
    }

    const viewed = run(
      "gh",
      ["pr", "view", branch, "--json", "state,mergedAt,url,statusCheckRollup"],
      { ...env, GH_PROMPT_DISABLED: "1" },
    );
    if (viewed.error !== undefined || viewed.status !== 0) {
      throw new Error(`the pull request for ${branch} was not read: ${why(viewed)}`);
    }
    return verdict(viewed.stdout, `the pull request for ${branch}`);
  }
}

/**
 * The policy refusal, when the candidate's diff makes one. The two checks are
 * the lander's: `POLICY_PATHS` and `approvalsChanged` in `src/land.ts`.
 */
function policyDiff(repo: string, base: string, head: string): LandOutcome | undefined {
  let touched: string[];
  let approvals: string[];
  try {
    touched = policyTouched(repo, base, head);
    approvals = approvalsChanged(repo, base, head);
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    throw new Error(`the diff of ${head.split("/").pop() ?? head} against ${base} was not read: ${said}`);
  }
  if (touched.length > 0) {
    return {
      landed: false,
      reason: "policy",
      detail: `the diff touches policy, which a candidate may not change: ${touched.join(", ")}`,
    };
  }
  if (approvals.length > 0) {
    return {
      landed: false,
      reason: "policy",
      detail:
        `the diff changes an approved: line, which a candidate may not do; ` +
        `only a commit made outside the gate approves: ${approvals.join(", ")}`,
    };
  }
  return undefined;
}

/** One check on a pull request, as `statusCheckRollup` reports it. */
interface RollupEntry {
  name?: string;
  conclusion?: string | null;
  state?: string | null;
  status?: string | null;
}

/** A conclusion or state that is a failure, as the site spells them. */
function failed(entry: RollupEntry): boolean {
  const said = (entry.conclusion ?? entry.state ?? "").toUpperCase();
  return said === "FAILURE" || said === "TIMED_OUT" || said === "CANCELLED" || said === "ERROR";
}

/** The shape `gh pr view --json state,mergedAt,url,statusCheckRollup` prints. */
interface Viewed {
  state?: string;
  mergedAt?: string | null;
  url?: string;
  statusCheckRollup?: RollupEntry[] | null;
}

/**
 * The answer `gh pr view --json state,mergedAt,url,statusCheckRollup` gives.
 * Merged is landed, a failed check or a closed pull request is refused with the
 * URL, and anything else — open and being checked — is not yet.
 */
function verdict(body: string, label: string): LandOutcome {
  let said: Viewed;
  try {
    said = JSON.parse(body.trim() === "" ? "{}" : body) as Viewed;
  } catch {
    throw new Error(`the pull request's state was not JSON: ${body.trim().split("\n")[0] ?? ""}`);
  }
  const at = said.url ?? label;
  const state = (said.state ?? "").toUpperCase();
  if (state === "MERGED" || (said.mergedAt ?? null) !== null) return { landed: true };
  const red = (said.statusCheckRollup ?? []).filter(failed);
  if (red.length > 0) {
    const names = red.map((entry) => entry.name ?? "a check").join(", ");
    return { landed: false, reason: "checks-failed", detail: `a check failed at ${at}: ${names}` };
  }
  if (state === "CLOSED") {
    return { landed: false, reason: "checks-failed", detail: `${at} was closed without a merge` };
  }
  return { landed: false, pending: true, detail: `${at} is waiting` };
}
