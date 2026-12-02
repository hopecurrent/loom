// SPDX-License-Identifier: LicenseRef-Proprietary
import { VERSION } from "./version.ts";
import { amendmentCommand } from "./amendment.ts";
import { brokerCommand, USAGE } from "./cli.ts";
import { costCommand } from "./cost.ts";
import { issueCommand } from "./issue.ts";
import { landCommand } from "./land.ts";
import { runnerCommand } from "./runner.ts";
import { LocalForge } from "./forge.ts";
import { sessionCommand } from "./session.ts";
import { DEFAULT_DB, Store } from "./store.ts";

const argv = process.argv.slice(2);

// `cost` reads its own subcommand and flags.
if (argv[0] === "cost") process.exit(costCommand(argv.slice(1)));

// `issue` reads task files only: it never opens a database.
if (argv[0] === "issue") {
  process.exit(
    issueCommand(argv.slice(1), {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `amendment` reads the plan's files only: an amendment and the issues it names.
if (argv[0] === "amendment") {
  process.exit(
    amendmentCommand(argv.slice(1), {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }, () => new Date()),
  );
}

// `land` opens its own lock and record: it never touches the job store.
if (argv[0] === "land") {
  process.exit(
    landCommand(argv.slice(1), {
      now: () => Date.now(),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `run` claims one job, runs one agent in one worktree, and reports it.
if (argv[0] === "run") process.exit(await runnerCommand(argv.slice(1)));

// `session` enqueues a batch, runs it under a concurrency, and says one sentence.
// The dispatcher also lands each green branch, one at a time, after its run.
if (argv[0] === "session") {
  const now = (): number => Date.now();
  const cwd = process.cwd();
  process.exit(
    await sessionCommand(argv.slice(1), {
      now,
      forge: new LocalForge({ cwd, env: process.env, now }),
    }),
  );
}

if (argv[0] === "version" || argv[0] === "--version") {
  console.log(`loom ${VERSION}`);
  process.exit(0);
}
if (argv.length === 0 || argv[0] === "help" || argv[0] === "--help") {
  console.log(USAGE);
  process.exit(0);
}

const store = Store.open(DEFAULT_DB);
process.exit(
  await brokerCommand(argv, {
    jobs: store,
    now: () => Date.now(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  }),
);
