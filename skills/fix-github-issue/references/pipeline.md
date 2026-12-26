# The fix pipeline

What happens between "this issue is real" and "this pull request merged", and why each step is
where it is. The driver that selects issues is somebody else's concern; this file is the machinery
one issue passes through.

## Shape

```
coder ──▶ push ──▶ prover ──▶ ready PR ──▶ review ──────────────────▶ pull master ──▶ merge
  ▲                  │                    (concurrent, no writes)    (one at a time)  ├▶ stale  ──▶ catch up, review again
  └── unprovable ────┘                                                                ├▶ revise ──▶ gather-more to the prover, block to the coder
                                                                    ├▶ park   ──▶ leave for a human
                                                                    └▶ dlq    ──▶ the landing dead-letter queue
```

Coding and reviewing are concurrent; merging is not. The **pull master** is the only serial stage,
because the base branch is the one thing every lane shares. It holds no agent and starts none, so
the serial section stays short: it decides whether a finished review still applies, and merges.

A review is a judgement about **one commit**, recorded with the SHA it read. The pull master decides
separately whether that judgement still holds when the branch reaches the front of the queue. An
earlier version updated branches from the base after they were reviewed, which moved the head out
from under a finished approval and forced lanes to park.

**One maker implements, another judges.** The two seats are set separately on purpose, and the
reviewer never runs the worker's maker's model: a reviewer from the author's maker shares its blind
spots by construction, and the merge gate exists precisely to have blind spots the author does not.
How a seat is filled (a roster tier or an explicit `engine[:model]`) is burn-down-github-issues'
`references/architecture.md`, "The roster and its tiers". The reviewer runs as its own process with
no shared context, reads the pull request and its receipts, re-runs the configured check and install
commands rather than trusting a claim of green, and returns a verdict.

## One terminal outcome per issue

| Outcome | What it means |
|---|---|
| `merged` | the reviewer approved, the proof was still fresh, the checks were green, and the branch landed |
| `closed` | a verdict ended the issue without code: already fixed, obsolete, or a proof-only issue proved; the receipt is a comment |
| `handed-off` | a person is needed: a product decision, or access an agent lacks. Work the worker finds larger than its appraisal is `out-of-band`, which a driver hands to carving, not to a person |
| `parked` | a pull request exists and a person owns the next call: the merge boundary refused it, or the issue changed under the review; the issue carries the reason |
| `dlq` | a machine gave up: the issue carries `loop/dlq: <phase>` (work, review, or landing from this pipeline) and the reason that put it there |
| `failed` | the worker or its confirmer failed with attempts remaining: the attempt is counted on the issue (`loop/attempts: N`) and the card goes back to Ready. Also a step that threw because the tracker could not be reached: nothing is counted or written, and the lane is kept |
| `left-alone` | the live gate refused the issue before a claim (a hold, a closed issue, a size over the ceiling); nothing was written |
| `busy` | another run's claim on the issue stands; nothing was written, and the driver places the card for it |
| `not-run` | a dry run reached a seat it does not run; nothing was tried, so nothing failed |
| `stopped` | the operator's stop unwound the lane; nothing was settled, and the lane is kept for the next run |
| `lease-lost` | this run's lease on the issue ran out unrenewed; its agents were stopped and nothing more was written |

## The verdict-file contract

Agents answer on disk, not in prose. Each role writes one JSON file into its lane, and the driver
reads that file; the agent's last message is a fallback channel, parsed for the first JSON object
it contains, because an agent that answered in chat has still done the thinking.

The Work phase is two seats. The coder (`code-github-issue`, `loop-code.json`) writes a verdict
naming its issue, one of `coded`, `already-fixed`, `obsolete`, `needs-decision`, `needs-human`,
`out-of-band`, `answered` (a `spike` issue's questions, answered with evidence and no pull request),
or `failed`, a reason, and for `coded` the branch, the pushed commit, the commit the gate passed
on, a hand-off for the prover, and what the change touches. `coded` is believed only when that
commit is the lane's head and the remote's head of the branch; the driver then announces it on
the issue as a `<!-- loop-step coded ... -->` comment carrying the hand-off. The prover
(`prove-github-issue`, `loop-proof.json`) writes `proved` with the ready pull request and the head
it proved, `unprovable` with what the coder must fix, a hand-off verdict, or `failed`. Together they
are one `WorkerResult` (`fixed` with the pull request, or the escape either seat took), which is all
the review and landing read. A verdict outside either set reads as no verdict at all.

An issue whose whole scope is verification (a matrix row's live pass, say) has nothing to code, and
a coder may not capture proof. So a first attempt's coder may answer `proof-only` with a hand-off
saying what must be shown, and the driver starts the prover on the issue with no branch, no seam,
and no pull request (`prove-github-issue`, "A proof-only issue"). `proved` then carries the proof as
`closeComment` and is settled like every worker's close: another maker's model reads the receipts
(`prompts/confirm-proof.md`), the live gate is read again, and the proof is posted as the closing
comment. A proof the second reader does not accept, a verification the prover cannot run, and one
that ran and failed each hold the issue for a person (`needs-human`) with the reason; none goes back
to a coder. The mark is the coder's verdict, made on each attempt: nothing durable on the issue
says proof-only, so an attempt that fails after the mark starts at the coder again.

Nothing is coded on this route, so the commit the lane held before the coder's turn is pinned, and
the mark and the proof are believed only against it. The prover is started only on a lane that is
still detached at that commit with no tracked file changed; a coder that committed, cut a branch, or
edited a tracked file and then answered `proof-only` is a failed attempt, and the prover is not
run. `proved` is believed only when it names that commit and the lane still holds nothing else.
Either refusal is a failed attempt like any other: counted, back to Ready while attempts remain, and
to the work dead-letter queue at the cap.

Where a first attempt starts is read from facts, never from a dead process's memory (`placeWork`):
a `coded` announcement whose commit is still its branch's head on the remote is proved, not coded
again; an `unproved` one is coded again on its branch with what could not be shown; a branch that
moved past its announcement is continued by a coder; anything else starts from the base. A refused
proof spends one attempt and goes straight back to a coder in the same process, until the attempts
run out.

The reviewer writes a decision of `merge`, `gather-more`, or `block`, its adequacy judgement, its
confidence, the blocking items, and its own classification of the diff. A decision outside that
set, or one naming a different pull request, reads as no verdict: anything that is not an explicit
rejection would otherwise fall through to the merge path.

A verdict from a process that exited non-zero is never a verdict. Treating one as trustworthy is
how a crashed reviewer's parting words could approve a merge.

## The review budget

`maxReviewRounds` is a **per-issue high-water mark, not a per-run allowance**. The count lives on
the issue as a label, so rounds spent in an earlier run are already spent. At the cap the issue is
ejected to the **review dead-letter queue** (`loop/dlq: review`): retained with the objection that
outlived the budget, and invisible to selection. The ejection clears `loop/reviews: N` (every
phase's dead letter clears its own counter), so removing the label, or `fix.ts --redrive`, is a
redrive with a fresh budget, and each redrive is counted on the issue as `loop/redrives: N`. This is what stops an
issue nobody can get right from cycling between worker and reviewer forever, one restart at a
time.

A round is spent whenever a rejection sends the work back or parks it, and recorded before the
revision starts, so a run killed mid-revision refunds nothing. Four things deliberately cost no
round: a reviewer that crashes or exits nonzero without a trusted verdict, which is not evidence
the issue is unworkable; a `stale` outcome, which is upstream churn rather than a defect in the
change; an approval the pull master declines to land (the merge boundary, a red check, a failed
smoke, a conflict, a refused line), which is not an objection a revision could answer; and a
merge, which ends the accounting because the issue is closing.

Parked and dead-lettered are different states. Parked means a person owns the next call, and
only two things park: the merge boundary refusing an approved change, and the issue changing under
the review (a hold, a pause, a claim). A dead letter means a machine gave up, and which queue says
which machine: `loop/dlq: work` for a worker that failed past its attempts, failed on a revision,
named no pull request, or left a draft or a dirty tree; `loop/dlq: review` for a spent budget or
a reviewer with no trusted verdict; `loop/dlq: landing` for a conflict, red, unfinished, or stuck checks,
a failed smoke, the refresh cap, a refused line, or an unreported merge. The burndown's appraisal
and carve queues are its own. Each queue is meant to be triaged differently
(`burn-down-github-issues/references/state-machine.md`, "Dead letters"); today every one waits
for a person, and the pull request carries the same label so the branch says what the issue says.

A tracker that could not be reached is neither. When `gh` fails because the connection failed or
timed out, the network had no way to the host, a host did not resolve, or the server answered with a
5xx, the failure says nothing about the work. An answer that carries a status is judged by the
status alone: a 422 whose detail quotes an outage is still a refusal. The status has to be printed
to be read: under `--jq`, `gh api` answers a gateway's HTML error page with a JSON parse error and
no status, which is not read as an outage, so the checks wait reads the pages of check suites whole
(`--paginate --slurp`) and picks the open suites out itself. The landing's read-only polls
(the checks wait's reads of the checks and of the check suites, the wait for the pull request to
show the pushed head, and the wait for the merge report) make the read again with backoff, five
seconds doubling to a minute, for up to five minutes of one outage; the checks wait also stops at
`checksTimeoutMinutes`. A step that still throws such a failure, in any phase, counts no attempt and
reaches no dead-letter queue: nothing is written on the issue, the lane is kept, and the outcome is
`failed` with the error as its reason. Its record is the kept lane and the log, as for a stop. The
live gate's read of an issue and of its comments throws such a failure as it came, so the last read
before a merge cannot turn an outage into a missing issue or an ordinary error. Only what `gh`
itself printed is read this way; a `git` command that could not reach the remote is still an
ordinary thrown step.

A reviewer rejection, whether `gather-more` or `block`, sends the work back for a revision rather
than parking it. Both name something a worker can act on, so giving up on the first one throws away
budget the issue never used.

## The merge boundary

`autoMerge` says what may land without a person: `always`, `code-only`, or `never`.

The five kinds are `code`, `ci`, `data`, `migration`, and `stored-string`. `ci` is the pipeline
itself, which is what the config's `touchPaths.ci` points at (workflow files) and, for the two
self-reports, any change to which commands CI runs or how it judges them; a test, a story, a
fixture, or a runner's configuration that the existing commands read is `code`. Both prompts say
so, because the union below means one over-report on either side parks the change.

The boundary does not rest on the worker's self-report alone. The classification the merge decision
uses is a union of three accounts: what the worker declared, what the reviewer independently
declared, and what a scan of the diff's paths against the configured `touchPaths` mechanically
shows, so an omission on any side can never widen what may merge. The residue is honest: `data` and
`stored-string` name runtime effects a path cannot reveal, so for those two the union of two
self-reports is the best available account, and it is why `code-only` parks them outright rather
than trusting a classifier. A missing classification from either agent fails closed: for the two
runtime-effect categories the reviewer's report is the only independent check on the worker's, and a
merge without it would rest on one self-report.

Two boundaries are not knobs, deliberately. The worker never edits production data, and it never
makes a product decision: an issue whose body asks a person to decide, settle, or rule on something
comes back as `needs-decision` with the question stated, however small the diff would have been.
That category is common in most trackers and it is the one place a plausible-looking diff can do
real harm.

A person can land an approved change the boundary parked with `fix.ts --issue <n> --land`. It
refuses anything else before it changes a label: no open pull request, a dead letter, or a newest
park that is not the boundary's (`--redrive` is the command for those). Then it lifts only the park,
on the issue and the pull request, leaving the review and attempt budgets alone, and continues the
pull request with no objection, so it is never recoded. The pull master then lands it with every
other gate in force: freshness, checks, the smoke command, the line, and the pinned merge.
Only the boundary is waived, only for that issue, and only when both agents
classified the change: a missing classification still fails closed. The pull request carries a
comment that a person cleared it, posted before the remaining gates run. The point ceiling is one of
the gates left in force, and it is asked with the refusals above, before any label changes: an issue
sized over it keeps its park, and `--max-points <n>` given with `--land` raises the ceiling for that
issue.

What `--land` owes before that landing depends on whether the approval still describes the head.
When the boundary parks an approved change it records the approval on the issue, ahead of the park's
own note: a `<!-- loop-step approved pr=... sha=... touches=... -->` comment naming the pull
request, the commit the reviewer read, and the classification the boundary judged. `--land` lands on
that record, with no return to draft, no prover, and no reviewer, when all of these hold: the record
is the newest `loop-step` on the issue (nothing was coded, and no proof refused, after it); the lane
and the pull request both still hold that commit; the pull request is ready; and that head's checks
are green as they stand, on one look with no wait. A check suite GitHub still has open on the head
is not part of that look: the merge gate waits for it on the approval, and judges whatever
registers in it. Each of those turns would only re-establish what the record says, and the ready
flip after them starts another full CI run on an unchanged head. The base is left to the merge gate:
movement outside the work is merged in and the approval stands, and movement into the work sends the
proof back to be reacquired and the head to be reviewed, as on any landing. Anything else (a park
written before the record existed, a head that moved, a draft, a check with no passing run) is
re-proved and re-reviewed, whose ready flip is what starts a new run.

On a `--land`, each check is judged by its best completed run on the head: a name a run passed under
has passed, whatever a newer run under that name did or is still doing. A second run on an unchanged
head that lost its runner is no verdict on a change the first run passed. A check no run passed is
judged as on any landing, and so is a check suite GitHub still has open on the head: the merge gate
waits for it to finish, and a check that first registers in it and fails refuses the merge. Every
other landing still refuses at once on any failed run.

A lease that cannot be renewed is a lease running out. A renewal that fails is tried again every
minute; when the last confirmed expiry is about to pass, the run marks the lease lost, stops the
agents it has on that issue, and its live gate refuses every merge and close from then on, since
another run may hold the issue by then.

A failing or unfinished build never merges. The pull master waits on the pull request's checks at
the last moment before merging, and when they fail or never finish the landing is a dead letter
(`loop/dlq: landing`) instead; a green local gate is not a substitute. The merge pins the head it read and confirms afterwards that the pull request
actually reports a merge, cancelling anything a merge queue scheduled instead.

The merge pins the head that lands, not the base it lands on. One driver's queue is single file,
and it looks upstream after every gate, but a person or another operator's loop can still merge in
the seconds between the last look and the merge. A repository closes that window by requiring
branches to be up to date before merging; without that rule the pipeline cannot prevent it, so it
detects it: after the merge it compares the base commit the merge landed on with the one the lane
last saw, and when they differ it says so on the pull request and tells the driver
(`unseenBase` on the merge event), so the floor checks that base first.

An observation of the checks is never proof of the whole list: they register one at a time after
a push, so neither an empty list, nor a short green one, nor one that has stopped changing says
that nothing else is coming. What complete looks like is therefore written down: `requiredChecks`
in the config, or the status checks the base branch's protection requires. The checks the reviewed
head carried are added to that list but cannot replace it, since a fast review sees a partly
registered list too. A landing waits until every expected check is present and green on the landing
head, every other check shown is green, and no check suite GitHub has opened on the head is
incomplete; suite data that cannot be read is waited on, never assumed. Checks are judged by name, since
a head can carry several nodes under one name (a run the repository's concurrency rule cancelled, the
skipped jobs of a run made while the pull request was a draft, and the run that counts): a name passes
on a node that succeeded, fails on a node that failed, and has no verdict yet when all it carries is
skipped or cancelled. A check that need not have run may rest on skipped; one that must may not, or a landing
could merge with no check having run, which branch protection alone does not prevent. Which checks
must have run is the written list (`requiredChecks` and the base branch's required status checks) and
every check that had passed on the head the reviewer read, since the approval counted on those. It is
not every name that head carried: a job skipped on every pull request by design (a release, a deploy on
push) was skipped at review too, and is passed over; a check that passed at review and is only skipped
on the landing head has stopped running, and is waited on. Three things this
rule deliberately allows, all on the one head that would land: a node that passed excuses a skipped or
cancelled sibling of the same name, whichever came later, since no ordering is read; `NEUTRAL` counts as
passed; and a check that was already skipped at review, and that the written list does not name, may be skipped. One thing it holds that it used not to: a cancelled
check with no passing sibling waits to `checksTimeoutMinutes` even under a name nobody expects, so a
repository whose concurrency rule cancels runs wants the run that counts to finish, or to be rerun by a
person. The loop never reruns a repository's checks itself. An installed app that opens a
suite on every push and runs nothing in it leaves that suite queued for ever, so such apps are
written down too, by slug, in `idleCheckSuiteApps`: a listed app's suite is passed over while it has
no run in it, and holds the landing like any other once it has one. The list is a person's statement
that the app runs nothing here, not a detection: a listed app that registers its first run after the
landing has passed is not seen, exactly as no observation could have seen it. With no written list the
landing is a dead letter that says so. Only `checks: 'none'` says the repository runs no checks on
a pull request, and every wait ends at `checksTimeoutMinutes`.

One wait ends sooner. A check run that sits `queued`, never started by its provider, is stuck, not
slow: a third-party check can stay queued on GitHub long after its provider's own job finished, and
waiting out `checksTimeoutMinutes` on it only delays the same dead letter while the landing line
stands still. The wait remembers when it first saw each check run queued, and once one has stayed
queued for `stuckCheckMinutes` (30 by default) the landing goes to `loop/dlq: landing` at once,
naming each stuck check with how long it sat (`check(s) stuck in queued, never started while this
landing watched: <check> (<M> minutes)`, or `(<S> seconds)` when it sat less than a minute). The time
is counted from the landing's first sight of the run queued, not from the check's creation, so it
is a floor on how long that run has waited, wherever the wait can tell one run from the next. A run
that starts is forgotten, and counted afresh if it is queued again. The wait knows a run from poll
to poll by three things: its name; its details link, or its place among the checks of its name when
it has no link; and its start time, which a GitHub Actions run already carries while it is still
queued (a start time `gh` prints as year 1, or one that is no date, counts as none). A
replacement that changes any of the three is counted from the poll that first shows it: a rerun
under a new link, and equally a rerun under the same link, or in the same place, with a start time
of its own. A place or a shared link says which run is which only while the list holds: when a name
carries fewer checks than at the poll before, one has gone and the wait cannot say which, so every
queued run of that name with no start time is counted afresh instead of taking the time of the run
whose place it moved into. One replacement is left that the wait cannot see: a run that takes the
name, the link or place, and the start time (or the lack of one) of the run before it, with no
fewer checks under the name. It inherits that run's time, and for it the reported time is not a
floor: it is how long the wait has seen a run queued under that name and link, which can be longer
than the replacement has existed, and the landing can be refused that much early. Only a check run
whose status is `queued` is judged this way: a commit status's `PENDING` cannot tell a queued job
from a running one, and a run that is `waiting` or `pending` is held by a person's approval or a
concurrency rule. The loop does not ask the provider what became of the job and does not rerun the
check; that is a person's, at the provider.

## Staying current, and when proof goes stale

**Upstream is more correct until the work is merged.** Every merge moves the base under everything
still in flight, and the base is the truth while a branch is a proposal against it. So no seat
begins on a stale lane, and nothing lands that lacks the current base. There are five moments, and
each one fetches, and merges the base forward (never a rebase) when the lane is behind at all:

| Moment | Who | What a base that moved costs |
|---|---|---|
| before the first line of a fix | the lane is cut from the fetched base | nothing; there is no work yet |
| before proving, at the seam between the two seats | the driver | the prover reruns the checks once, because its head is no longer the gated one |
| before a revision or a redrive | the driver | nothing beyond the merge; the author revises against current code |
| before a review | the driver | see the table below: the proof stands, or goes back to be reacquired |
| before the merge, at the front of the queue | the pull master | see the table below: the approval stands, or the head is reviewed again |

A branch is never updated **while** a review is running against it, because that moves the head out
from under the verdict. The catch-up happens before the reviewer starts and again when the pull
master takes the branch, and the head that lands is the caught-up one: the merge pins it, and the
checks that gate it are the checks of that head.

No seat merges the base itself or chases it mid-turn: staying current happens at the seams, where
the driver catches the lane up before the next seat starts. The driver never resolves a conflict;
one it meets at a seam fails the attempt, and one it meets before a review or the merge is a landing
dead letter.

Catching up and having stale proof are different questions. Whether a lane catches up is decided
by whether it is behind at all. What that catch-up costs is the freshness rule in
[`prove-work-on-github`](../../prove-work-on-github/references/freshness-and-reproof.md): did the
world move beneath the proof. Decay is a function of how much of the incoming change intersects the
paths the proof covers, judged against the commit the proof or the verdict was pinned to. The
incoming change is listed with rename detection off, so a module the base renames away counts by
its old path, and it is intersected twice: with the closure of the tree before the merge, and with
the closure of the merged tree, which can resolve an import the change never edited to a file the
base added (`./config` reaching a new `config.ts` ahead of `config/index.ts`).

**Covered paths are the import closure, not the edited files.** That distinction is the whole
mechanism. A check-command receipt or a rendered frame depends on every module beneath the
component, so a base change to a shared chassis file invalidates the proof while touching nothing
the diff touched. Comparing filenames alone calls that fresh and merges it. At merge time the
pipeline therefore walks the branch's imports transitively and intersects the incoming change
against that graph. A component's closure can run to dozens of modules, including shared helpers a
filename comparison misses entirely.

Some paths are outside any import graph and invalidate everything in flight: whatever the config's
`alwaysInvalidates` names, typically the lockfile, the manifest, the schema and its migrations,
generated output, build configs, and the workflows. Those short-circuit to stale. The mirror of
that list is `releaseArtifacts`: files the repository's own release machinery rewrites on every
landing, whose movement alone never invalidates an approval, plus a version-only manifest bump,
which is recognized as release noise without an entry.

Two modules can also depend on each other through the database, with no import between them: one
writes the rows the other reads. Where the config's `sharedTables` says which files declare tables
and how a declaration spells one (a code symbol and an SQL name), a third instrument runs after the
global invalidators: an incoming file counts when it names a table that a file the branch changed
names too. A file names a table by the declared symbol as a whole word, or by the SQL name inside
SQL: a `.sql` file, a template tagged `sql` (type arguments between the tag and the template are
read past, as `sql<{ id: number; label: string }[]>` writes them), or a literal handed to `sql.raw`
or `sql.identifier`, each operand where there are several. The incoming file is read at the merge
base and at the pinned base, so a change that stops naming a table counts as one that starts; the
branch's files are read from the lane, as the closure is. A file names every table, on either
side, when what it says in SQL is not all in its text. That is any use of `sql.raw` or
`sql.identifier` other than a call whose operands are all literals: an operand built at run time,
an optional call, a call with type arguments, the member passed along uncalled. It is also a `sql<`
whose type arguments do not close within 4,096 characters, and a file whose templates nest or stay
open so that reading them would cost more than 16 times the file's length. These hits join the closure's
and replace nothing: `alwaysInvalidates` still answers first, so a schema file or a migration
listed there invalidates everything as before, and `releaseArtifacts` are not read for tables.
Without the key the rule is off and no file is read for it.

Freshness gates an **approval**, not a rejection. A rejection names a gap in the work, and the base
moving does not fill it, so a rejected change catches up and goes straight to its revision rather
than being re-reviewed first. Re-reviewing one only re-derives it, at the cost of a full review
reaching the same verdict twice.

| Incoming change | Before a review | Before the merge |
|---|---|---|
| none | the review starts | the merge proceeds |
| only files `releaseArtifacts` names, none of them in the work's import closure, and protection is known not to require an up-to-date branch | the base is merged in; the proof stands | no catch-up and no new CI run: the merge itself brings them in, on the head that was checked. A version-only manifest bump, or protection that cannot be read, catches up as usual |
| nothing the closure reaches on either side of the merge, and the branch's own change is byte-identical across the merge (compared by patch id) | the base is merged in; the proof stands; the review starts on the caught-up head | the base is merged in; the approval stands; the pull master waits on the caught-up head's checks and lands that head |
| inside the closure, or a global invalidator, or the merge altered the branch's own change | the base is merged in; the proof is stale; the card goes back to Proving, not to a revision: the author reruns the checks and reacquires what the movement reached on the same pull request, spending no review round | the base is merged in; the approval no longer describes what would land; the head is **re-reviewed**, spending no round |
| a module that names a database table the change's own files name too, where `sharedTables` is set | as inside the closure: the proof is stale and is reacquired | as inside the closure: the head is re-reviewed |
| any, on a **rejection** | | the base is merged in and the author revises; the verdict still stands |
| a closure too large to compute | treated as inside the closure; the conservative answer is the cheap one | the same |
| any, when the closure reaches a computed `import()` or `require()` | treated as inside the closure: only the running code knows what that call loads, so any incoming file may be it | the same |
| any, when the table scan cannot be completed: a changed path that is not a file, a read that fails, more than 2,000 files or 16 MiB to read, or declaration files that derive no table | treated as reaching a table the change names; the driver's log says why | the same |
| conflicts | a landing dead letter; the driver does not resolve conflicts | the same |

Reproofs and re-reviews caused by the base are bounded together by the refresh cap; past it the
landing is a dead letter, because a base that keeps landing into these files needs a quiet moment
or a person.

Only the merge is serialized. A catch-up and its re-review run outside the lock, because holding it
across a review would stall every other lane behind one stale branch; the lock is then re-entered
with a fresh staleness check, since the base can move again while queued.

## Draft until complete, to protect the CI budget

Every push to an open pull request spends a CI run, and a driver working several issues at once
multiplies that. So the coder pushes before any pull request exists, the prover pushes nothing to
the branch, opens the pull request as a draft, attaches its proof, and marks it ready only as a
statement that the work is proved. A revision round puts it back to draft first, so the pushes in
between are free. Because the coder pushes with no pull request open, a workflow's `on: push`
should be limited to the base branch, or every Coding push spends CI.

The pipeline refuses to review a draft: a draft is the prover's own statement that the work is
unproved, and approving one can bless a branch a coder still intends to push to.

The adopting repository's workflow has to cooperate: gate the job on the pull request not being a
draft and carry the ready-for-review event in the trigger types, so a draft queues nothing and the
checks run once, at the moment the branch is declared finished.

## Resuming what a crash left

The pull master runs inside the driver's process rather than as its own, so merging happens only
while a run is alive. A run that dies after opening pull requests does not strand them outright: the
next start resumes each stranded pull request from the prover's verdict file its lane still holds
(or, in a lane an older run left, the single worker's),
before selecting anything new. Result-file clearing is role-specific precisely so that starting a
reviewer does not destroy the verdict this resume depends on.

The verdict is trusted only as far as it can be corroborated: it must name the issue whose lane it
sits in, the pull request must still be open, and the lane must sit at that pull request's remote
head, or the resume would review a tree that is not what would merge. A prover's `proved` must also
carry what `runProve` asks of one: a `gateRun` recording the deciding command passing at the lane's
head, whenever a command is owed, and naming the variables of `project.ciEnvironment` where that is
configured. The gated commit that decides this is the one the newest `coded`
announcement on the issue names; with no announcement, or one that cannot be read, it is unknown,
and a record is owed. A `proved` that fails the check is a lane with no usable verdict. The safety
labels that gate selection gate resumption too.

Two windows remain unrecoverable, because no trusted verdict exists on disk during them: after the
pull request opens and before the verdict file is written, and during a revision between clearing
the old verdict and landing the new one. Both are reported rather than resumed.

## Embedding the pipeline

A driver hands the pipeline a context and gets one outcome per issue back. Three optional points
let a driver shape the merge without the pipeline learning why:

- **`project.smokeCommand`** runs in the lane after the pull request's checks are green and before
  the merge, against the exact head that would land. A non-zero exit or a timeout
  (`smokeTimeoutMinutes`, ten by default) sends the landing to `loop/dlq: landing` with the
  command's last lines as the reason. A build is not a boot: a change can
  compile, type-check, and pass every test and still fail the moment the result starts, and this
  is the only gate that starts it.
- **`ctx.mayMerge`** is asked once, just before every merge. A driver holding its line waits before
  answering; one that gives up answers with a reason, and the landing is a dead letter
  (`loop/dlq: landing`) without spending a review round. Absent means always allowed.
- **`ctx.afterMerge`** is told once after every confirmed merge, with the issue, the pull request,
  the merged SHA, the time, and the paths that landed, while the lane still exists.
- **`project.followBase`** fast-forwards the main checkout to the remote base after every confirmed
  merge, so a dev server running there shows each fix as it lands. Only a fast-forward, and only
  when that checkout has the base branch checked out with a clean tracked tree (untracked files
  do not count); another branch, local edits, or a diverged history is logged and left alone. When
  a landed path matches `alwaysInvalidates`, the log says the checkout needs its install or codegen
  rerun. Off by default.

Every park carries its reason to the issue as a comment and to the pull request as `loop/parked`,
whichever gate produced it.

## Known gaps

Extracting the pull master into its own process, with enough durable state on the pull request to
land without the lane's memory, is the standing design gap.

The import-closure walk follows outgoing imports from the diff's files only: it does not see
reverse consumers of a changed module, CSS or asset dependencies, or coupling
through the database, which `sharedTables` covers in part (below). The `alwaysInvalidates` list is
the blunt instrument covering what the walk
cannot see; a repository with heavy non-import coupling should widen that list rather than trust
the closure. The closure is a much better approximation than filename equality, and it is not a
substitute for CI on the merged result.

`sharedTables` sees database coupling only as far as the changed files spell it:

- **Indirect readers.** The rule is judged at the width of the branch's changed files, not their
  closure: at closure width nearly every server module names nearly every table, and the rule would
  tell nothing apart. A change that reads a table through a loader one import away, and names no
  table itself, is not linked to that table's writers.
- **A table the branch stopped naming.** The branch's files are read from the lane alone, so a
  change that removes its last mention of a table no longer names it. Only the base's files are
  read on both sides of their change.
- **Undeclared relations.** A relation no declaration file declares (a view, a table only a
  migration creates) is never matched. A change to its definition is a migration and belongs in
  `alwaysInvalidates`; a change to a module that reads it goes unseen.
- **Coupling the source does not spell.** A trigger or a cascade that carries a write from one
  table into another, a contract inside a column's contents, a reader outside the repository, and
  any store that is not a table.
- **SQL the scan does not read as SQL.** A query written in a plain string, or under a tag other
  than `sql`, names a table only by its symbol; an alias of the tag is another tag
  (`import { sql as q }`, or `const typed = sql<Row>` used as a tag). A relation's name built at
  run time is recognized only where the text spells `sql.raw` or `sql.identifier`, behind a dot or
  an optional chain. The member reached through brackets (`sql['raw']`) or taken off the tag
  (`const { raw } = sql`), and any other way of building a name, is not recognized as one.
- **A template the scan ends early.** This one is a miss, not an extra reproof. Inside a template's
  interpolation the scan reads strings, comments, and nested templates past whole, and does not
  tell a regular expression literal from code. A regular expression there that holds a closing
  brace (`${name.replace(/}/g, '')}`), or a quote or a comment mark that hides an opening brace
  from the scan, ends the interpolation early in the scan's eyes. If a backtick then stands between
  that point and the template's real end (in the expression itself, as in `` /}`/ ``, or in a string
  or a template later in the same interpolation), the scan ends the template there and does not
  read the SQL after it. A table named only in that remainder is not seen.
- **A code token the declaration does not write.** Where an ORM derives the token code uses from
  the declared name, one pattern with two groups cannot describe the table.

In the other direction the rule can cost a reproof that was not owed. The scan reads text, not
syntax, so a comment that spells a table's symbol names the table; there is no notion of a test
file, so a changed test that names a table counts; and a run-time name counts as every table. So
does a bare mention of `sql.raw` or `sql.identifier` in a comment or in prose, and a `sql` followed
by a `<` that opens no type arguments: a comparison, or a redirection in a script
(`report.sql < input`), reads as type arguments that never close. The
grain is the table: any two files naming one are linked, whether or not the changed code touched
what the other reads.

A dynamic `import()` or a `require()` with a literal specifier is followed like any other import.
A literal stays one in parentheses and under a type assertion whose type is written in names
(`'./locales/fr' as string`), and a comment anywhere in the call is read past whole, a line comment
to whichever line terminator ends it. `require` may put `!` or `?.` before its parenthesis.
A literal that holds a backslash is not read as one, because an escape can hide the quote that ends
it (`'./locales\')/' + name`); it counts as computed, and so does `require` called with type
arguments (`require<Locale>(name)`). Both cost a reproof where the operand was one literal after
all, and hide nothing.
One whose operand is computed (a concatenation such as `'./locales/' + name`, an interpolated
template, a variable, a call) names a target only the running code knows, so the walk fails closed:
when any module the change reaches holds one, every incoming file counts as inside the closure, and
the driver's log names the module. The cost is deliberate and can be wide. Work that reaches such a
module gets nothing from the closure: any base movement sends its proof back to be reacquired, or
its approval to a re-review, against the refresh cap. A computed load in a module much of the tree
imports (a config loader, say) puts all of that tree's work in this position. The scan reads text,
not syntax, so a comment or a string that spells such a call counts too. A load the scan does not
read as `import()` or `require()` stays invisible: a bundler's glob import, a loader behind another
name, and `require` taken as a value and called from there (`(require)(name)`,
`require.call(null, name)`).

Issue bodies and comments are an untrusted instruction channel read by agents whose approval gates
are bypassed; the worktree and read-only contracts are prompts, not sandboxes. The mitigation
today is scope (small sized issues, code-only merges, an other-maker review gate) and trust in the
tracker's authors, not enforcement.

Of the five dead-letter queues only the review queue has been exercised end to end, by a redrive
that continued a parked pull request to a merge; the others are written, not proven.

## What a killed agent leaves behind

The driver kills an agent in three cases, and what it does with the answer files differs on purpose.
An agent killed at its cap (`agentTimeoutMinutes`, 45 by default) is never trusted: an engine can exit
0 on its way down, so the run is given exit 124, no seat reads what it left, its answer files are
deleted, and the failure says it timed out and at how many minutes. An agent that ends under an
operator's stop is `stopped`: nothing is settled from it, but its files and its lane are kept, because
the next run start may resume a `fixed` verdict whose pull request is open at the same head. An agent
killed because the run lost its lease is settled as `lease-lost`, and nothing is written. The
asymmetry between the first two is deliberate: a stop interrupts a worker that may have finished,
while a cap kills one that, by definition, had not.

The processes go the same way in all three, and after an agent's own exit too. Every agent leads a
process group (`setsid`), and where the user's systemd manager will make one, it also runs in a
transient scope of its own (`systemd-run --user --scope`), a cgroup named
`loop-<issue>-<role>-<random>.scope`. A kill signals the scope and the group. When the agent ends,
however it ends, whatever is still running in either gets SIGTERM, then SIGKILL after ten seconds,
and the lane waits for that. That starts on the agent's exit, not when its output ends, so a
process that kept the agent's output open is stopped then and does not hold the lane until the cap.
A stop of the run waits the same way: it returns once each agent's scope and group are empty, and
what it reports as having survived SIGKILL counts those too. Whether a scope is empty is read from
its cgroup, not from the unit's state: a scope systemd is already stopping, because the driver's
service was told to stop, is no longer active and can still hold a process that ignores SIGTERM,
which is waited for, killed, and counted like any other. A read that fails says nothing, least of
all that the scope is empty: when `systemctl --user show` does not answer, the cgroup is read
without it, and when that cannot be read either the scope is treated as still holding a process.
It is signalled, asked again until the grace runs out, and sent SIGKILL; if nothing has shown it
empty by then, the agent's exit logs that what it left could not be checked, and a stop counts it
among the agents it reports. The scope is what reaches a process
that left the group: an emulator booted in the background, or a server under a `setsid` of its own.
Where no scope can be made (no systemd, or no user manager answering), only the group is addressed,
and a process that detached from it outlives the agent.

A driver run as a systemd service is contained by that service: when the service ends, even by
SIGKILL, systemd takes down what is left in it. A scope is outside the service, so where the
driver's service belongs to the user's own manager each agent's scope is bound to it (`BindsTo=`)
and is stopped when the service ends. Where the service belongs to another manager (a system
service), the scope cannot be bound, so none is made and only the group is addressed; run the
driver as a user service to have both.

Two consequences follow. A daemon that lanes share (an adb server, a Gradle daemon) dies with the
agent that happened to start it, so start it before the run where lanes must share one. A process
started through a service manager (`systemd-run`, a container runtime) lives in another cgroup and
is not reached.

