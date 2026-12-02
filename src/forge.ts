// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The forge: how a finished branch becomes a commit on `main`.
 *
 * A local repository and a hosted forge answer the same two questions. The
 * local adapter pushes the branch, takes the land lock, merges `main` into it,
 * runs `.loom/checks` from `main`, and pushes the tested tree. A hosted forge
 * would push the branch, open or update a pull request, arm auto-merge, and
 * read the required check or the queue. The caller sees a `LandOutcome` either
 * way and never learns which one ran.
 *
 * The run never holds the credential this adapter uses: the dispatcher supplies
 * the environment, and the workspace has none.
 */

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Job } from "./core/index.ts";
import { DEFAULT_LAND_DB, land } from "./land.ts";
import type { LandResult } from "./land.ts";
import { resolveRepo } from "./runner.ts";

/** A branch offered to the gate. */
export interface Candidate {
  /** The target repository's checkout. */
  repo: string;
  /** The branch that carries the candidate. */
  branch: string;
  /** The base branch the candidate is judged against; `main` by default. */
  base?: string;
  /** The remote that holds the base and receives the landing; `origin` by default. */
  remote?: string;
}

/** What the caller learns. A hosted forge fills the same fields. */
export interface LandOutcome {
  landed: boolean;
  /** Why not, when `landed` is false. */
  reason?: string;
  /**
   * What the local lander returned, when it has one. A `checks-failed` or
   * `policy` refusal with a result carries the failing command and its output
   * into the fix task; without one the task has only the reason.
   */
  result?: LandResult;
}

/** Candidate to main, on whatever hosts the gate. */
export interface Forge {
  /** Offer the branch: push it, and on a hosted forge open or update the PR. */
  submit(candidate: Candidate): Promise<void>;
  /** Take the candidate to a verdict: land it, or say why not. */
  land(candidate: Candidate): Promise<LandOutcome>;
}

export interface LocalForgeOptions {
  /** The directory the lander's database is named from. */
  cwd: string;
  env?: NodeJS.ProcessEnv;
  now: () => number;
  db?: string;
  holder?: string;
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

/** The branch a finished run left, as a candidate for the gate. */
export function candidateFor(job: Job, cwd: string): Candidate {
  return { repo: resolveRepo(job.repo, cwd), branch: `job/${job.id}`, base: job.base };
}

/** The local adapter: git, a lock, the merge, the checks, the push. */
export class LocalForge implements Forge {
  private readonly options: LocalForgeOptions;

  constructor(options: LocalForgeOptions) {
    this.options = options;
  }

  async submit(candidate: Candidate): Promise<void> {
    const remote = candidate.remote ?? "origin";
    const pushed = spawnSync(
      "git",
      ["-C", candidate.repo, "push", "--quiet", remote, `refs/heads/${candidate.branch}:refs/heads/${candidate.branch}`],
      { encoding: "utf8", env: cleanEnv(this.options.env ?? process.env) },
    );
    if (pushed.error !== undefined || pushed.status !== 0) {
      const why =
        pushed.error?.message ?? (pushed.stderr.trim() || `exit ${pushed.status ?? "none"}`);
      throw new Error(`the branch ${candidate.branch} was not pushed: ${why.split("\n")[0] ?? why}`);
    }
  }

  async land(candidate: Candidate): Promise<LandOutcome> {
    const result = land({
      repo: candidate.repo,
      branch: candidate.branch,
      ...(candidate.base === undefined ? {} : { base: candidate.base }),
      ...(candidate.remote === undefined ? {} : { remote: candidate.remote }),
      db: this.options.db ?? join(this.options.cwd, DEFAULT_LAND_DB),
      holder: this.options.holder ?? `forge-${process.pid}`,
      now: this.options.now,
    });
    return result.landed
      ? { landed: true, result }
      : { landed: false, reason: result.reason, result };
  }
}
