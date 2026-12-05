# The specification of the gate

**Reader.** Whoever builds the landing path, and whoever runs the check suite of
the target repository. After reading, they can take ten branches that each pass
on their own and land exactly the ones that keep passing together.

MUST, MUST NOT, and SHOULD have the meaning RFC 2119 and RFC 8174 give them, and
stand only in requirements. Requirements start with their ids.

## Summary

A worker's branch is green on the tree the worker built it on. That tree is not
the tree it will land into. Ten workers start from the same base, each lands a
green branch, and nobody has built the eleventh state (the combination).

The gate is the only thing that tests the combination. It takes one branch at a
time, merges it onto the current tip, and runs the full suite on the merged
tree. Green there is green. Green on the worker's tree is a claim.

## 1. Words

| word | meaning here |
|---|---|
| candidate | a finished job's branch, offered for landing |
| base commit | the commit `main` pointed at when the candidate was enqueued |
| merged tree | the result of merging the candidate onto the current `main` |
| check | one command the target repository names: build, test, lint, fmt |
| land | move `main` to a commit that includes the candidate |
| checks | the set of checks a target repository requires, owned by the target |
| checks file | `.loom/checks` in the target repository: one shell command per line |
| forge file | `.loom/forge` in the target repository: one word, `local` or `github` |
| merge step | how a candidate becomes a commit on `main`: the local lander, or a pull request the site merges |

## 2. Requirements

### 2.1 Becoming a candidate

**`GATE-candidate`.** Only a job in `succeeded` whose branch exists and whose
recorded checks all passed MAY become a candidate.

**`GATE-branch`.** A candidate MUST record the branch, the base commit, and the
commit at its head.

**`GATE-unique`.** A candidate MUST be enqueued once. A second enqueue of the
same commit MUST be refused.

### 2.2 Testing the combination

**`GATE-merged`.** The gate MUST run every check on the merged tree, not on the
candidate's own tree. A check that passed on the candidate alone is not
evidence about the merge.

**`GATE-serial`.** Exactly one candidate MUST land at a time. Two landings MUST
NOT overlap.

**`GATE-rebase`.** If `main` moved since the candidate was tested, the gate MUST
merge again and re-run every check before landing.

**`GATE-checks`.** The gate MUST use the target repository's own check command and
MUST NOT hold an opinion about what a check should be. The gate applies the
repository's checks and does not define them.

**`GATE-checks-source`.** The gate MUST read the checks from `main`, not from the
candidate's merged tree. A candidate MUST NOT be able to change the checks it
is judged by.

> **Informative.** Without this requirement a worker can add a weaker check to
> the same commit it wants landed, and the gate reads the weaker one. The
> candidate would grade itself, which is the one thing a gate exists to prevent.
> The checks are read at `main`'s commit before the merge; the checks then run in the
> merged tree.

**`GATE-noforce`.** The gate MUST land by fast-forward or a merge commit. It
MUST NOT force-push `main` and MUST NOT rewrite a landed commit.

**`GATE-reject`.** A candidate whose merged tree fails a check MUST be rejected
and MUST NOT land. It MUST be recorded as rejected, with the failing check.

**`GATE-github-submit`.** On a hosted forge, a candidate MUST have at most one
open pull request. Offering a candidate that already has an open pull request
MUST NOT open a second one.

> **Informative.** A forge whose submit runs on every tick would otherwise add
> a pull request a tick, and the site's checks and its reviewers would see the
> same candidate several times. The adapter asks the site for the branch's open
> pull requests first and opens one only when the answer is none; a create the
> site refuses because one already exists is not a failure.

**`GATE-github-verdict`.** On a hosted forge, the gate MUST take a pull request
to a verdict or answer that it has none yet. A pull request that has merged is
a landing; one whose check failed, or that was closed without a merge, is a
refusal with reason `checks-failed` and the pull request's URL; one still being
checked is *pending*. A pending answer MUST NOT write a land record, use an
attempt, or move the thread, so the next pass offers the same candidate again.
A candidate whose diff touches `checks`, `.loom/`, `.github/workflows/`, or an
`approved:` line MUST be refused with reason `policy` before auto-merge is
armed.

> **Informative.** The site's checks take minutes and a pass is one tick, so the
> gate cannot always answer in the pass that asks. The two answers it does give
> are the lander's own policy checks, applied to the diff the site will merge,
> so a candidate cannot arm auto-merge on a diff that would grade itself.

**`GATE-forge-choice`.** A target repository MUST name its merge step in
`.loom/forge`, which holds one word, `local` or `github`, and the space and
line ends around that word MUST NOT count. The gate MUST read the word from
the base branch's commit and MUST NOT read it from a candidate's branch or the
working tree. A repository whose base commit holds no `.loom/forge` MUST use
the local merge step. A file that holds any other word MUST stop the pass
before it applies an action, with exit status 2 and one line naming that word
and the two accepted words.

> **Informative.** A repository whose checks are the site's own wants the
> GitHub merge step, and a repository that builds on this machine wants the
> local one; the choice is the repository's, not the install's. Reading the
> file from the base commit is `GATE-checks-source`'s reason again: a candidate
> that can change the choice is a candidate that grades itself, and `.loom/` is
> already a path the gate refuses a candidate to touch. The word is checked
> rather than defaulted, because a mistyped choice silently landed by another
> step is the failure this requirement exists to make loud.

### 2.3 The record

**`GATE-evidence`.** A landing MUST record the candidate, the base it was tested
on, the commit it landed as, and every check that passed, with the time.

**`GATE-truth`.** A landed commit MUST be one a fresh clone of `main` can build
and pass every check from, with no state that exists only on the build box.

## 3. Informative

**Speculation.** Testing candidate *n+1* against *n*'s tree while *n* lands is
the throughput move once serial landing is the bottleneck. It is deliberately
not required here; it changes the failure modes (a speculative test is not a
landing) and should be added only when the queue, not the box, is the limit.

**Why one at a time.** Batching several candidates into one merged-tree run is
tempting. It makes a failure ambiguous and makes the queue's throughput depend
on the batch size rather than on the work. Start serial, measure, and batch only
if the measurement says the suite is the cost.
