// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The forge: how a finished branch becomes a commit on `main`.
 *
 * A local repository and a hosted forge answer the same three questions. The
 * local adapter pushes the branch, takes the land lock, merges `main` into it,
 * runs `.loom/checks` from `main`, and pushes the tested tree; after the land
 * it deletes the branch from the remote. A hosted forge would push the branch,
 * open or update a pull request, arm auto-merge, read the required check or the
 * queue, and delete the branch once it is merged. The caller sees a
 * `LandOutcome` either way and never learns which one ran.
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
   * The gate has not answered yet. A hosted forge takes minutes over its
   * checks, where a tick is one pass, so its answer to `land` may be "ask
   * again": nothing was refused and nothing landed. The local adapter never
   * sets it. The caller writes no land record and moves no thread on one, so
   * the next pass offers the same candidate again.
   */
  pending?: boolean;
  /**
   * One line about the answer, when the forge has one to give: the failing
   * check, or the pull request a pending answer is waiting on.
   */
  detail?: string;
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
  /**
   * Delete the branch from the remote, after it has landed. A branch the
   * remote does not have counts as deleted; a site that refuses the delete
   * throws, and the caller logs it and asks again.
   */
  remove(candidate: Candidate): Promise<void>;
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

  async remove(candidate: Candidate): Promise<void> {
    const remote = candidate.remote ?? "origin";
    const branch = candidate.branch;
    const deleted = spawnSync(
      "git",
      ["-C", candidate.repo, "push", "--quiet", remote, `:refs/heads/${branch}`],
      { encoding: "utf8", env: cleanEnv(this.options.env ?? process.env) },
    );
    if (deleted.error === undefined && deleted.status === 0) return;
    // A branch the remote never held is already deleted, and the second tick
    // that asks for it after the first one deleted it is not a refusal.
    const there = spawnSync(
      "git",
      ["-C", candidate.repo, "ls-remote", "--heads", remote, `refs/heads/${branch}`],
      { encoding: "utf8", env: cleanEnv(this.options.env ?? process.env) },
    );
    if (there.error === undefined && there.status === 0 && there.stdout.trim() === "") return;
    const why =
      deleted.error?.message ?? (deleted.stderr.trim() || `exit ${deleted.status ?? "none"}`);
    throw new Error(`the branch ${branch} was not removed: ${why.split("\n")[0] ?? why}`);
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
