# The specification of a job

**Reader.** Whoever enqueues work (the caller service, the command line, a test)
and whoever runs it. After reading, they can hand Loom one unit of
work and know every state it may pass through.

MUST, MUST NOT, and SHOULD have the meaning RFC 2119 and RFC 8174 give them, and
stand only in requirements. Requirements start with their ids.

## Summary

A job is one unit of work a worker may be handed: a repository, a starting
commit, an agent to run, and a task for that agent to carry out. A job is
identified by an id the caller chooses. Loom stores the job, hands it out under
a lease, and records how it ended.

A job carries *where* and *what*, never *whether it was good*. The last of those
belongs to the gate.

## 1. Words

| word | meaning here |
|---|---|
| job | one unit of work, identified by `id` |
| source | who asked for the job: `the caller`, `cli`, `cron`, or a test |
| repo | which repository the job runs in, as a stable slug |
| base | the commit or branch the worker branches from |
| task | a path or reference to the instruction the agent reads |
| input commit | the commit the task file is read from, when the job names one |
| model | the model the job's agent runs on, when the job names one |
| candidate | the branch a green run left, and the commit that branch held then |
| agent | which worker image and configuration runs the task |
| attempt | one claim of one job; a job may be claimed more than once |
| state | what kind of custody the job is in |

## 2. Requirements

### 2.1 Identity

**`JOB-id`.** A job MUST have an `id` supplied by the caller. The id MUST be 1
to 128 bytes of printable ASCII and MUST NOT contain whitespace.

**`JOB-idempotent`.** Enqueueing a job whose `id` is already known MUST NOT
create a second job and MUST NOT change the stored one. A caller that retries a
request must be unable to create the work twice.

**`JOB-source`.** Every job MUST record its source.

**`JOB-base-current`.** A tick and `loom approve` MUST read the base branch as
it stands on the target's remote, not as the clone last left it. Before it reads
anything, each MUST update the clone's base branch from the remote's branch of
the same name, with one fetch that names that branch alone; it MUST NOT depend
on the clone's fetch configuration and MUST NOT prune, so a branch that exists
only in the clone, including a run's `job/` branch, is left as it is. The update
MUST be fast-forward only: when the clone's base branch holds a commit the
remote's branch lacks, the tick MUST exit 1, naming both commits, and apply no
action, and `loom approve` MUST exit 1, writing no row. A clone with no remote
MUST be read as it stands, without error.

**`JOB-approve`.** An issue MUST become a thread when `loom approve --repo=NAME
--issue=PATH [--base=main]` names it. The verb MUST read the file at the commit
`base` names, and never from the working tree, so an uncommitted `approved:`
line approves nothing. It MUST open one thread for that target and issue, in
`waiting`, whose input commit is the commit it read the file at. It MUST refuse,
writing no row and naming the cause, when the file is absent at that commit,
when the file holds no `approved:` date at that commit, when the store already
holds a thread for that target and issue, or when a `blocked-by` id of the
issue has no thread in the store.

**`JOB-withdraw`.** The owner MUST be able to take an approval back with `loom
withdraw --repo=NAME --issue=ID --reason=TEXT`. The verb MUST park the thread
for that target and issue, carrying the reason, through the same transition a
park uses, so the row and its `thread_events` row commit together or not at
all. The parked thread MUST be left out of the tick's approved list, and
`decide` MUST give no action for it. The verb MUST refuse, with exit status 1,
writing no row, and naming the cause, when the store holds no thread for that
target and issue, when the thread is `landed`, or when the thread is `running`;
the last refusal MUST say to cancel the job first.

**`JOB-resume`.** The owner MUST be able to start a stopped issue again with
`loom resume --repo=NAME --issue=ID [--reason=TEXT]`. The verb MUST move the
thread for that target and issue from `parked` to `ready`, through the same
transition a release uses, so the row and its `thread_events` row commit
together or not at all, and it MUST print one line naming the target, the issue
and the new state. The resumed thread MUST be in the tick's approved list again,
so the next pass queues an attempt for it. The verb MUST refuse, with exit
status 1, writing no row, and naming the cause, when the store holds no thread
for that target and issue, when the thread is in any state other than `parked`,
or when the thread was withdrawn, that is when its reason holds
`NO_LONGER_APPROVED`: only a commit made outside the gate approves an issue
the owner took back. It MUST exit 2, changing nothing, when a required flag is
missing or a flag is unknown.

**`JOB-thread-copy`.** The store MUST be able to write a whole thread, with its
history, as another store returned it, through `copyIn`, in one transaction. It
MUST write every field of that thread as given, `createdAt` and `updatedAt`
included, and MUST append one `thread_events` row whose transition is `copy-in`,
whose `from_state` and `to_state` are the thread's own state, and whose detail
is the one the caller hands in, so the row and its event commit together or not
at all. It MUST refuse, writing no row and appending no event, when the store
already holds a thread for that target and issue.

**`JOB-thread-read-only`.** The store MUST be able to open a thread store that
already exists, for reading only, through `openReadOnly`, so a command that only
reads another install's threads changes it in no way. It MUST refuse, creating
no folder and no file, when no store exists at the path, naming that path. It
MUST open the file read-only and run none of the statements that create the
tables. It MUST check that the `threads` table holds every column a read
returns, and MUST refuse, naming the first column the table lacks, when it does
not.

**`JOB-migrate-status`.** The core MUST name what a migration does with a thread
of each status, as `actionForState`, a pure function that reads no clock and
opens no store. A thread that is `landed` gives `copy`; a thread that is
`waiting`, `ready`, or `parked` gives `move`; a thread that is `running` or
`candidate` gives `leave`, because work that has started finishes in the install
where the work started. The function MUST return one of those three and MUST NOT
return `already-here`, which a later rule may use. The choice MUST be written as
a switch with no default branch, so that a status with no row is refused by the
type checker.

**`JOB-migrate-plan`.** The core MUST name what a migration does with the
threads of two installs, as `planMigration`, a pure function that reads no
clock, opens no store, writes nothing, and changes neither array and no thread.
`from` holds the threads of the old install and `here` the threads of the new
one. With a `repo`, the function MUST first drop every thread of `from` whose
`target` differs from it, so the owner moves one repository at a time. It MUST
return one step for each thread that remains, in the order of `from`, and the
first row of this table that matches MUST decide the step's action.

| the thread from `from` | action |
|---|---|
| `here` holds a thread with the same `target` and the same `issue` | `already-here` |
| any other thread | `actionForState(thread.state)` |

**`JOB-migrate-lines`.** The printable form of a plan MUST be named
`migrationLines`, a pure function of the steps of a plan and a `dryRun` flag
that reads no clock and opens no store. It MUST return one line for each step,
in the order of the steps, and then one last line. The line of a step MUST be
`migrate TARGET: ISSUE, STATE, WORD`, where `TARGET`, `ISSUE`, and `STATE` are
the fields of the step's thread and `WORD` is the second column of this table,
or the third when `dryRun` is true.

| action | `WORD` | `WORD` when `dryRun` is true |
|---|---|---|
| `copy` | `copied` | `would copy` |
| `move` | `moved` | `would move` |
| `leave` | `left` | `left` |
| `already-here` | `already here` | `already here` |

The last line MUST be `migrate: A copied, B moved, C left, D already here`,
where `A`, `B`, `C`, and `D` are the counts of the four actions among the
steps. When `dryRun` is true it MUST be
`migrate: A would copy, B would move, C left, D already here`, so a dry run
counts what it would do in the same words as the lines before it.

**`JOB-migrate-write`.** The step of a plan MUST be written to the thread stores
of the two installs by `applyMigration`, which MUST take the steps and the two
stores with the folders and the time. It MUST handle the steps in the order of
the plan, and the action of a step MUST decide the calls:

| action | calls |
|---|---|
| `copy` | `here.copyIn(step.thread, now, "from " + fromDir)` |
| `move` | the same `copyIn` call, then `from.park(target, issue, now, "moved to " + hereDir)` |
| `leave`, `already-here` | none |

A `copyIn` that returns `ok: false` MUST leave that step with no `park` call,
and the next step MUST be handled. A `park` that returns `ok: false` with the
reason `parked` MUST leave the old thread with its own reason, and the next step
MUST be handled. A `park` that returns `ok: false` with any other reason MUST
throw `migrate TARGET: ISSUE: MESSAGE`, and the steps before it MUST stay
written.

**`JOB-migrate`.** `loom migrate` MUST move the threads of another install into
this one, through `migrateCommand`. It MUST accept three arguments, `--from=PATH`,
`--repo=NAME`, and the bare word `--dry-run`, and an empty `PATH` or `NAME` MUST
count as absent. It MUST hold no rule of its own, and it MUST take these steps in
this order:

1. Resolve `PATH` against the working folder, and open `var/weaver.db` in it
   read-only.
2. Open this install's thread store.
3. Plan with `planMigration` over the threads of the two stores and `NAME`, and
   close the read-only store.
4. Print the plan with `migrationLines`, one line each, with the `dryRun` flag.
5. With `--dry-run`, close this install's store and stop, having written
   nothing.
6. With no step whose action is `copy` or `move`, close this install's store and
   stop, having written nothing.
7. Open the old store for writing, apply the plan with `applyMigration`, this
   folder as the folder it went to, and close both stores.

| what happened | exit status |
|---|---|
| the plan was printed, and written unless `--dry-run` says otherwise | 0 |
| the old store could not be opened, or `applyMigration` threw | 1, with `loom migrate: MESSAGE` on standard error |
| an argument is unknown or missing, or `PATH` or `NAME` is empty | 2, with the usage line on standard error |

### 2.2 Content

**`JOB-where`.** A job MUST name its `repo` and its `base`.

**`JOB-what`.** A job MUST name its `agent` and its `task`.

**`JOB-input-commit`.** A job MAY name an `input_commit`. When it does, its
`task` MUST be a path inside the job's `repo`, and the run MUST read the task
from the worktree at that commit rather than from the caller's checkout as it
stands. The run MUST first check that the file at that path in its worktree
holds what the commit holds there. A file that differs, or that the commit or
the worktree does not hold, MUST fail the run with the reason `configuration`,
and the agent MUST NOT be started. A job that names no `input_commit` reads its
`task` where it stands, and this rule does not apply to it.

**`JOB-next-attempt-input`.** The job that the tick queues for the first attempt
of a thread MUST name the thread's input commit. The job that the tick queues
for a later attempt MUST name no `input_commit`, because its `task` is a file
that loom writes outside the repository. The tick MUST build the text of that
file from the issue as the thread's input commit holds it.

**`JOB-model`.** A job MAY name a `model`. When it does, the worker that runs
the job MUST run that model, and MUST refuse the job before the agent starts,
spending nothing, when the model is outside its `LOOM_MODELS_ALLOWED`. The run
MUST compare the model its usage names with the job's, and a difference MUST
fail the run with the reason `configuration`, because a run on another model is
not the run the caller asked for. A job that names no model runs the worker's
`LOOM_MODEL`, and this rule's comparison does not apply to it.

**`JOB-candidate`.** A result that is `succeeded` MUST name its candidate: the
branch the run committed on and the head that branch held when the run ended.
The store MUST refuse a `succeeded` result that names no branch or no head, and
the refusal MUST change no row and append no event. The head is read when the
run ends, so a gate reading the record tests the commit the run left and not
whatever the branch points at when the gate arrives. A result that is `failed`
names no candidate, and a candidate it carries MUST NOT be recorded.

**`JOB-priority`.** A job MUST carry an integer priority, defaulting to 0.
Selection MUST prefer a higher priority.

**`JOB-attempts`.** A job MUST carry `max_attempts`, defaulting to 2. A claim
MUST increment `attempts`. A job whose `attempts` has reached `max_attempts`
MUST NOT be claimable again.

**`JOB-approved-from-store`.** The tick MUST start work for an issue only when
the issue has a thread: its approved list MUST be one entry for each thread of
the target that is neither `landed` nor `parked`, and it MUST NOT be built by
listing a directory or by reading an `approved:` line on its own. An entry's
`input_commit` MUST be the thread's input commit; its `blocked-by` and priority
MUST be read from the issue file at that commit.

A file on the target's `main` that carries an `approved:` date and has no
thread MUST give no action. The owner hands an issue to the tick by opening its
thread (`loom approve`), so a file that was worked before the tick existed is
not run a second time.

**`JOB-waiting-starts`.** A thread in `waiting` MUST start once every issue its
`blocked-by` names has a thread in `landed`. The tick MUST queue the thread's
first attempt then, as it does for a `ready` thread, and MUST apply the same
limits: the day's cap, the allowed models, the thread's budgets, and at most one
live job for each thread. A thread with a blocker that has not landed MUST give
no action. No command moves a thread to `ready` for this; the tick makes that
move itself when it queues the attempt.

**`JOB-finished-run-settles`.** A thread can be `running` and name no candidate
while the job of its last attempt is `succeeded`. When that job names a
candidate, the tick MUST give no action for the thread, and the next pass
records the candidate on the thread. The tick MUST park the thread only when
that job names no candidate.

### 2.3 States

**`JOB-states`.** A job's state MUST be exactly one of:

| state | meaning |
|---|---|
| `queued` | waiting to be claimed |
| `leased` | claimed, not yet reported started |
| `running` | the worker reported it started |
| `succeeded` | the attempt ended green |
| `failed` | the attempt ended red |
| `cancelled` | a person took it away |
| `lost` | custody expired with no attempts left |

**`JOB-terminal`.** A job in `succeeded`, `failed`, `cancelled`, or `lost` MUST
NOT be claimable and MUST NOT be reaped.

**`JOB-custody`.** Only a job in `leased` or `running` MAY accept a result.

**`JOB-cancel`.** A cancel MUST move a job that is not terminal to `cancelled`,
advance its fence, remove its lease, and append one `cancelled` event carrying
the reason, in one transaction. A cancel of a terminal job MUST be refused and
MUST change no row.

**`JOB-transitions`.** The only transitions are:

| from | to | cause |
|---|---|---|
| `queued` | `leased` | a claim |
| `leased` | `running` | the worker reports started |
| `leased`, `running` | `succeeded`, `failed` | a result on a live fence |
| any non-terminal | `cancelled` | a cancel |
| `leased`, `running` | `queued`, `lost` | a reap |

### 2.4 The record

**`JOB-event`.** Every change of state MUST append an event with a strictly
increasing sequence number, the time, the kind, the job id, and a detail.

**`JOB-history`.** An event MUST NOT be updated or deleted. The event log is
the record of what the fleet did, and a correction is a new event.

**`JOB-issue-spend`.** An issue's recorded spending MUST be the sum of the
ledger rows of its runs. The tick MUST add an attempt's cost to its thread when
it records the attempt as finished, whether the run succeeded, failed, ended by
a cancel, or lost its lease to the reaper, and MUST charge each run once: a later pass
over an attempt already charged MUST record no further spending. Loom MUST NOT
estimate the figure, and MUST NOT price it itself; it sums what the ledger
holds for the attempt's job id.

## 3. Informative

The spec deliberately does not say what "succeeded" means. Loom records the
worker's own report; the checks that justify it are named separately and the
gate is what turns them into a landing. A job can succeed and still never land.
