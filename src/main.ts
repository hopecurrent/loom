// SPDX-License-Identifier: LicenseRef-Proprietary
import { VERSION } from "./version.ts";
import { amendmentCommand } from "./amendment.ts";
import { approvedCommand } from "./approved.ts";
import { brokerCommand, USAGE } from "./cli.ts";
import { costCommand } from "./cost.ts";
import { issueCommand } from "./issue.ts";
import { landCommand } from "./land.ts";

import { LocalForge } from "./forge.ts";
import { tickCommand } from "./tick.ts";
import { ThreadDb, lanesCommand } from "./thread.ts";
import { weaverCommand } from "./weaver.ts";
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
// target, builds the view and prints what `decide` returns, and applies nothing
// yet (`src/tick.ts`). It is not a batch, so it is answered before the weaver's
// own flags and forge.
if (argv[0] === "weaver" && argv[1] === "tick") {
  process.exit(
    await tickCommand(argv.slice(2), {
      now: () => Date.now(),
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    }),
  );
}

// `weaver` enqueues a batch, monitors it, and says one sentence.
// Workers execute independently via claim/hold/done/fail; weaver only watches.
if (argv[0] === "weaver") {
  const now = (): number => Date.now();
  const cwd = process.cwd();
  process.exit(
    await weaverCommand(argv.slice(1), {
      now,
      forge: new LocalForge({ cwd, env: process.env, now }),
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
