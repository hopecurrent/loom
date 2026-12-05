// SPDX-License-Identifier: LicenseRef-Proprietary
import { VERSION } from "./version.ts";
import { amendmentCommand } from "./amendment.ts";
import { approveCommand, resumeCommand, withdrawCommand } from "./approve.ts";
import { approvedCommand } from "./approved.ts";
import { brokerCommand, USAGE } from "./cli.ts";
import { costCommand } from "./cost.ts";
import { issueCommand } from "./issue.ts";
import { landCommand } from "./land.ts";
import { migrateCommand } from "./migrate.ts";

import { TICK_USAGE, tickCommand } from "./tick.ts";
import { ThreadDb, lanesCommand } from "./thread.ts";
import { workerCommand } from "./worker.ts";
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

// `approved` reads the owner's word from `main`'s commit only: it never reads
// the working tree and never opens a database.
if (argv[0] === "approved") {
  process.exit(
    approvedCommand(argv.slice(1), {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `approve` reads one issue's approval from a commit and opens its thread: it
// is the other way in from the tick's scan (`src/approve.ts`).
if (argv[0] === "approve") {
  process.exit(
    await approveCommand(argv.slice(1), {
      now: () => Date.now(),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `withdraw` takes one approval back before it lands: it parks the thread
// (`src/approve.ts`).
if (argv[0] === "withdraw") {
  process.exit(
    await withdrawCommand(argv.slice(1), {
      now: () => Date.now(),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `resume` starts a stopped issue again: it moves a parked thread back to
// `ready` (`src/approve.ts`).
if (argv[0] === "resume") {
  process.exit(
    await resumeCommand(argv.slice(1), {
      now: () => Date.now(),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `migrate` moves another install's threads into this one: it reads the old
// store, prints the plan, and writes it unless `--dry-run` (`src/migrate.ts`).
if (argv[0] === "migrate") {
  process.exit(
    await migrateCommand(argv.slice(1), {
      now: () => Date.now(),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `worker` reads the deployment's config only: it never opens a database.
if (argv[0] === "worker") {
  process.exit(
    workerCommand(argv.slice(1), {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
      env: process.env,
    }),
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

// `weaver tick` is one pass of the timer: it takes the tick lock, fetches the
// target, builds the view, prints what `decide` returns, and applies the
// actions (`src/tick.ts`). No other `weaver` verb is left: a bare `weaver`, or
// one this file does not know, is a usage error.
if (argv[0] === "weaver") {
  if (argv[1] !== "tick") {
    console.error(TICK_USAGE);
    process.exit(2);
  }
  process.exit(
    await tickCommand(argv.slice(2), {
      now: () => Date.now(),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `lanes` reads the thread record and prints it: one line per thread.
if (argv[0] === "lanes") {
  const threads = ThreadDb.open();
  try {
    process.exit(
      lanesCommand(argv.slice(1), {
        threads,
        out: (line) => console.log(line),
      }),
    );
  } finally {
    threads.close();
  }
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
