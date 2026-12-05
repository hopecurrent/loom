// SPDX-License-Identifier: LicenseRef-Proprietary
/**
 * The broker, from a terminal. A thin layer over the `Jobs` need: this file
 * parses arguments and prints one line; it never opens a database itself.
 */
import { DEFAULT_TTL_MS } from "./core/index.ts";
import type { Jobs } from "./store.ts";

export const USAGE = `usage: loom <command>

  enqueue --id=ID --repo=NAME --task=PATH [--base=main] [--agent=NAME] [--priority=N]
          [--input-commit=SHA]   (with it, --task is a path inside the repository)
          [--model=ID]           (the model this job runs; default: the worker's LOOM_MODEL)
  claim   --worker=NAME [--ttl=MS]
  hold    ID --fence=N
  done    ID --fence=N [--branch=NAME --head=COMMIT]
  fail    ID --fence=N
  cancel  ID [--reason=TEXT]
  reap
  leases
  events  [--after=N]
  weaver  tick --repo=NAME [--base=main]
  worker  check [--agent-dir=PATH] [--provider=NAME] [--owner-auth=PATH]
  worker  day [--db=PATH]      (the day's spend against LOOM_DAY_CAP_USD)
  cost    add|report|export …   (see: loom cost --help)
  issue   check FILE…          (the sections a task file must state)
  approved --repo=PATH         (the issues the owner approved, read from main)
  approve --repo=NAME --issue=PATH [--base=main]   (open one approved issue's thread)
  withdraw --repo=NAME --issue=ID --reason=TEXT   (take an approval back before it lands)
  resume  --repo=NAME --issue=ID [--reason=TEXT]  (start a stopped issue again)
  migrate --from=PATH [--repo=NAME] [--dry-run]   (move issues from another install)
  lanes   [--repo=NAME]        (the threads: issue, state, attempts, spend)
  version`;

interface Args {
  positional: string[];
  flags: Record<string, string | true>;
}

function parse(argv: readonly string[]): Args {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (const arg of argv) {
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq === -1) flags[body] = true;
    else flags[body.slice(0, eq)] = body.slice(eq + 1);
  }
  return { positional, flags };
}

function text(flags: Args["flags"], name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" ? value : undefined;
}

function number_(flags: Args["flags"], name: string, fallback?: number): number | undefined {
  const value = text(flags, name);
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`--${name} must be a whole number`);
  return n;
}

export interface BrokerDeps {
  jobs: Jobs;
  now: () => number;
  out: (line: string) => void;
  err: (line: string) => void;
}

export async function brokerCommand(argv: readonly string[], deps: BrokerDeps): Promise<number> {
  const [command, ...rest] = argv;
  const { positional, flags } = parse(rest);
  const { jobs, now, out, err } = deps;

  try {
    switch (command) {
      case "enqueue": {
        const job = await jobs.enqueue({
          id: text(flags, "id") ?? "",
          source: text(flags, "source") ?? "cli",
          repo: text(flags, "repo") ?? "",
          base: text(flags, "base") ?? "main",
          task: text(flags, "task") ?? "",
          inputCommit: text(flags, "input-commit") ?? null,
          model: text(flags, "model") ?? null,
          agent: text(flags, "agent") ?? "agent",
          priority: number_(flags, "priority", 0),
          createdAt: now(),
        });
        out(`enqueued ${job.id} for ${job.repo}`);
        return 0;
      }
      case "claim": {
        const lease = await jobs.claim(
          text(flags, "worker") ?? "worker",
          number_(flags, "ttl", DEFAULT_TTL_MS) ?? DEFAULT_TTL_MS,
          now(),
        );
        if (!lease) {
          out("nothing to claim");
          return 0;
        }
        out(`claimed ${lease.jobId} ${lease.worker} ${lease.fence} ${new Date(lease.until).toISOString()}`);
        return 0;
      }
      case "hold": {
        const id = positional[0] ?? text(flags, "id") ?? "";
        const fence = number_(flags, "fence");
        if (fence === undefined) throw new Error("--fence is required");
        const ok = await jobs.hold(id, fence, now());
        if (!ok) {
          err(`refused: ${id} fence ${fence} is stale`);
          return 1;
        }
        out(`hold ${id} fence ${fence}`);
        return 0;
      }
      case "done":
      case "fail": {
        const id = positional[0] ?? text(flags, "id") ?? "";
        const fence = number_(flags, "fence");
        if (fence === undefined) throw new Error("--fence is required");
        // A green result names its candidate; `done` without both is the
        // store's refusal, so the caller reads one message for one rule.
        const candidate = {
          branch: text(flags, "branch") ?? "",
          head: text(flags, "head") ?? "",
        };
        const outcome = command === "fail" ? "failed" : (text(flags, "outcome") ?? "succeeded");
        if (outcome !== "succeeded" && outcome !== "failed") throw new Error("--outcome is succeeded or failed");
        const ok = await jobs.finish(id, fence, outcome, now(), candidate);
        if (!ok) {
          err(`refused: ${id} fence ${fence} is stale`);
          return 1;
        }
        out(`${outcome} ${id}`);
        return 0;
      }
      case "cancel": {
        const id = positional[0] ?? text(flags, "id") ?? "";
        if (id === "") {
          err("loom: cancel needs a job id");
          return 2;
        }
        const result = await jobs.cancel(id, text(flags, "reason") ?? null, now());
        if (result.kind === "unknown") {
          err(`loom: no job ${id}`);
          return 1;
        }
        if (result.kind === "terminal") {
          err(`loom: ${id} is ${result.state}; a cancel would change nothing`);
          return 1;
        }
        out(
          `cancelled ${id} fence ${result.fence}${result.leaseEnded ? " lease ended" : ""}`,
        );
        return 0;
      }
      case "reap": {
        const n = await jobs.reap(now());
        out(`reaped ${n} lease${n === 1 ? "" : "s"}`);
        return 0;
      }
      case "leases": {
        const all = await jobs.leases();
        if (all.length === 0) out("no leases");
        for (const lease of all) out(`${lease.jobId} ${lease.worker} ${lease.fence} ${new Date(lease.until).toISOString()}`);
        return 0;
      }
      case "events": {
        const after = number_(flags, "after", 0) ?? 0;
        for (const event of await jobs.events(after)) out(`${event.seq} ${event.kind} ${event.jobId ?? "-"}`);
        return 0;
      }
      case "help":
      case undefined:
        out(USAGE);
        return 0;
      default:
        err(`loom: unknown command "${command}"`);
        return 2;
    }
  } catch (error) {
    err(`loom: ${(error as Error).message}`);
    return 2;
  }
}
