# Operating a run

Written for someone who arrives with no context: how to start a run, tell whether it is healthy,
read what it did, and finish what it could not. `adopting.md` covers configuring a repository the
first time; this file covers every run after that. One named issue is the sibling fix skill's
command rather than a flag on the loop; see its SKILL.md.

## Identify the driver by its lock, never by a pattern

The loop writes its own pid to `<worktreeRoot>/runs/loop.lock` and releases it on exit. That file
is the only trustworthy identity.

```bash
PID=$(cat <worktreeRoot>/runs/loop.lock)
ps -o command= -p "$PID"            # confirm it names loop.ts before you trust it
```

**Do not find the driver with `pgrep -f loop.ts`.** Two ways that goes wrong:

- Launching under `nohup` or a shell wrapper leaves a short-lived parent that matches the pattern
  and exits within a second. A watcher armed on it reports the run finished moments in, while the
  real run continues.
- A monitor whose own command line contains the pattern matches itself, so the process never looks
  absent and the watch never ends.

The same rule applies to counting agents: `ps | grep -c` counts the grep, and an engine may show
up as several processes (a node wrapper plus a native binary). Trust counters derived from the run
log, and verify process state with a direct check on a pid you already confirmed.

## Watch the run

The driver tees everything it prints to `<worktreeRoot>/runs/driver.log` (every run, appended,
each opened by a `run pid N started` header), the floor's walks and readouts included; each agent
additionally gets `runs/<issue>-<role>-<timestamp>.log`. Driver lines are timestamped `HH:MM:SS`;
everything else is agent output echoed through.

**Watch with the shipped watcher, not with shell.** From inside the repository:

```bash
bun run <this-skill-dir>/watch.ts           # events from the current run; exits when the driver exits
bun run <this-skill-dir>/watch.ts --all     # every line
bun run <this-skill-dir>/watch.ts --wait    # silent until the run ends, then its terminal lines
```

It finds the driver by the lock, follows the two logs in-process, and exits on its own, so it is
one command with nothing to approve. An agent must not compose the equivalent from `tail -F`,
`kill -0`, `pgrep`, `nohup`, or a subshell: each of those is a separate thing a harness has to
approve, the approval prompts stall the run they were meant to watch, and the hand-rolled version
gets line-buffering wrong often enough that silence and health look the same. If the watcher
cannot show you something you need, that is a change to `watch.ts`, not a reason to write a
pipeline.

Start the driver the same way: `bun run <this-skill-dir>/loop.ts ...` in a terminal of its own,
or as a harness background task with stdout sent to a file. It does not need `nohup`.

When another loop or job shares the machine's memory, `--concurrency <n>` gives that one run fewer
worker lanes than the config's `concurrency`, which stays what unattended runs get. It sizes the
workers only; appraisers hold no worktree and keep `appraiserConcurrency`.

## The operator board

On by default. Besides the timestamped log, the driver prints one board line per issue the moment
its state changes, the whole board every five minutes (`--pulse <minutes>` changes the cadence),
and the elapsed pause on every poll of the switch while the line is paused. `--silent` turns all
three off and leaves the log alone.

```
🎫 #1234  ✅ Merged  (PR #1250 merged 2026-03-03T14:56:02Z)  🟢 active  ⏱ 14:56:10 3/3/2026  fix(search): return a page
🎫 #1240  🙋 Parked  (autoMerge is code-only and the change touches migration)  🟢 active  ⏱ 15:02:44 3/3/2026  feat(...)
⏸️ paused 4m 30s  holding the merge queue  ⏱ 20:07:12
💓 pulse  ⏸️ paused 5m 0s (floor: liveness is down)  ⏱ 15:07:00 3/3/2026  🔨 2 work  🙋 1 human  ✅ 1 done
```

The word after the emoji is the card's lane, exactly as the GitHub board shows it (📏 Appraising,
🟢 Ready, 🔨 Coding, 🔍 Evidence under review, 🚀 Merging, ☠️ Review DLQ, 🙋 Parked, ✅ Merged,
and the rest of the thirty-six in `references/state-machine.md`); the emoji is the lane's phase,
and the pulse counts cards per phase. The console and the board are one projection, so a line
here and a card there never disagree. A lane change is printed the moment it happens, so a merge
never waits for the pulse.

A pause is silent at one place by design: a lane already inside the check-wait for its pull request
consults the switch only once the checks are green, so a `pause` written during a long CI run shows
its first board line when that wait ends. The `🟢 active` or `⏸️ paused` segment on every other
board line reflects the switch as the driver last read it.

The counters worth watching, and what a stall in each means:

| Signal | Meaning |
|---|---|
| `running appraiser on #N` | sizing; read-only, minutes each, three at a time by default |
| `running worker on #N` | fixing and proving; tens of minutes is normal |
| `running reviewer on #N` | judging; as long as CI takes, waited on inside one turn |
| `review round N of M` | a rejection was recorded; the issue is being revised |
| `merge PR #N` | the pull master landed it |
| `park #N` | the merge boundary refused an approved change, or the issue changed under the review; a person owns the landing |
| `weighing the question on a panel of A, B, C` | a seat raised `needs-decision` and three frontier models are each answering it; their reviews land on the issue one by one |
| `panel: N of M decided; proceed` or `; hold` | the panel's receipt is on the issue: `proceed` sends the card back to be appraised with the decisions as its ruling, `hold` parks it with what is still open |
| `no decision panel (<why>); held for a person` | fewer than three distinct models are reachable, or the issue spent its panels; the hold is applied as before |
| `label #N needs-decision` or `needs-human` | handed off before any pull request; the reason is a comment on the issue, and the label keeps it out of selection until removed |
| `to the <phase> DLQ` | a machine gave up: the worker past its attempts, the review budget spent, or a landing that could not complete; the issue carries `loop/dlq: <phase>` |

**Reviews stuck at zero while workers finish is the signature of a gate refusing everything.** A
dirty-worktree bug looks like this: every worker's pull request goes to `loop/dlq: work` and no
reviewer ever runs.

When watching for failure, match every terminal state rather than the happy path. Silence from a
filter that only greps for success is indistinguishable from a healthy run:

```
worker failed|reviewer wrote no verdict|exceeded [0-9]+ minutes|refusing to merge
|did not report a merge|conflicts with|uncommitted changes|Cannot find|SyntaxError
```

## When the line is paused

The line is the file switch `<worktreeRoot>/runs/line-switch`; this is the one list of where the
running loop reads it, and the other references point here. A paused line holds:

- the appraisal stage, once, before it starts (the knife a size callback starts inside that stage
  runs under the same check, not one of its own);
- every Ready card before its dispatch, and every pull request with no driver before its resume;
- every merge, through the fix pipeline's `mayMerge` hook, which the loop answers by waiting for
  `go`; a stranded pull request resumed at the run's start reaches it here too. The one exception
  is a floor incident's fix, which passes a pause the floor wrote (it is the merge that clears it)
  and still waits on a person's.

The start-of-run work before those seams is not held: the repair, the stranded-lane resume up to
its merge, and the knife's sweep (its revisits and redrives included) run on a paused line. The
statechart guards the knife's dispatch and revisit with `lineActive` as well
(`state-machine.md`); the loop does not yet hold there.

A paused seam logs one line, `line is paused (<reason>); holding <where> until <path> says go`,
and then nothing until it resumes. That silence is the point, not a hang. `cat` the switch file to
see the state and the reason. A reason beginning `floor:` was written by the floor and names what
it found wrong; the ledger on `<worktreeRoot>/floor/` and the walk's readout in the driver log say
more, and the floor releases its own pause once nothing on it is wrong. A reason without that
prefix was written by a person, and only a person clears it:
`echo go > <worktreeRoot>/runs/line-switch`.

## When the line is finishing

Write `finish` to `<worktreeRoot>/runs/line-switch` for a planned stop. The first read latches
finishing for this process: a later `go` does not reopen worker admission. Unlike a signal stop,
finish kills no child and cancels no admitted work. It is unrelated to `--floor drain`, which
keeps its floor verification meaning.

Every queued Ready card and driverless pull request refuses dispatch on finish, including a
worker seam already holding on pause. Each refused item logs once and leaves its card in place.
An item already admitted runs on.

- The start-of-run stranded resume does not refuse yet.
- Appraisal does not refuse yet.
- The knife does not refuse yet.

Merges still hold on `finish` until a person writes `go`; merge passage and automatic exit belong
to #53. Writing `go` releases that merge hold without reopening worker admission. A `finish` left
in the file is read by the next run, so write `go` before restarting.

## What is not a bug

- **`#N not selected: over this run's limit of 5 (--limit raises it)`**, or `not resumed` for a
  pull request waiting on a driver. The issue is Ready; the run took the first `limit` of them (5 by
  default). `--limit` raises it for one run, or the next run takes it. The limit goes first to the
  cards Ready when the run starts, then to pull requests with no driver, then to what the sizing
  stage made Ready.
- **`Working N issue(s) already Ready ... beside the sweep and the sizing stage` before
  `Sweeping trunks, claims, and pauses`.** Cards an earlier run sized start at once, and the sweep
  and the sizing stage run beside them, so their lines interleave with the lanes'.
  `Resuming N pull request(s) with no driver` and `Working N more issue(s) the sweep and the sizing
  stage left Ready` follow when those are done. A lane that settles meanwhile admits nothing until
  then.
- **`#N  admitted mid-run: ...` after a lane settles.** The refill placed the backlog again and
  found a card this run made eligible (its blocker merged, the knife carved it, its trunk released
  it). It counts against `--limit` like any other.
- **`#N  resumed mid-run: its dead letter was lifted (...)` after a lane settles.** A person removed
  the `loop/dlq: <phase>` label from an issue with a pull request while the run was going, and the
  run read the tracker both before and after: once with the label on, then in a refill with it gone.
  The run resumes that pull request itself and counts the resume against `--limit`. The line comes
  before the resume's own checks, so it can be followed by a stop: a line when the lane is locked or
  unreadable, no line when another run's claim stands on the thread.
- **A dead letter was lifted during a run and the log has no line for it.** One of two things.
  The run never observed the lift: it reads the tracker at the start and in each refill (when a
  lane settles or the pool goes idle), so a letter it wrote and a person lifted before the next
  refill was never read with the label on, and neither was a lift made once `--limit` was spent,
  since a refill with no room reads nothing. Or the run observed it and the card was not waiting
  for a driver: it carried another run's `loop/working`, a hold, or a pause, or its pull request had
  closed, and the selection passes over such a card without a line. In both cases the next start
  takes it up if it is still waiting then. A lift the run observes and declines for another reason
  has its line: `not resumed: its dead letter was lifted, but this run's limit of N is spent`, or
  the selection's own (`not the loop's`, `the loop never worked it`, `not resumed: <reason>`,
  `could not read its thread`).
- **`#N  waits on #M, closed without completing; a person decides whether it still applies`.** The
  blocker closed not planned or as a duplicate; nothing moves the dependent out of Blocked by sibling
  by itself, so the run says so once.
- **`board: N card(s) placed by their facts` and a burst of `board:` lines at startup.** The run
  start puts every card in the window where its facts say before any seat moves one; a card a
  person dragged somewhere the facts do not support goes back, with the line saying where and
  why. `backlog by lane: A1 12, B1 3, ...` right after it is the window collapsed to lanes, and it
  is the answer to "why did nothing get selected": B1 is the workers' queue, A1 the appraisers'.
- **`repair: #N is open but PR #M merged ... closing with a pointer` at startup.** An earlier run
  merged the pull request and died before recording the close. The repair closes the issue, puts
  the merge on the floor, and prevents the issue being fixed a second time.
- **A worker exits non-zero and the issue goes back to Ready.** The driver refuses to trust the
  answer of a process that failed. The attempt is counted on the issue as `loop/attempts: N`, and
  a later run picks it up normally until `maxWorkerAttempts` sends it to `loop/dlq: work`. This
  is the fail-closed path working.
- **`loop/coded-by: <maker>` labels on an issue.** Each records that a model from that maker took a
  coding or proving turn on the issue, written before the turn could leave a commit. The review
  gate reads them, so a reviewer never shares a coder's maker even when a coder died before
  announcing its work. The loop never clears them, since it cannot tell reliably that an earlier
  coder's work is gone. A review dead letter that names a maker means no reviewer of another maker
  was seated: redrive it with one. Do not remove the label to get past it; it may be the only
  record of that maker's work on another branch or in an unpushed lane of the same issue, and
  removing it waives the check for all of that work.
- **An issue is parked.** Parking is a handoff, not an error. The work is on the pull request.
- **An issue is a dead letter.** `to the landing DLQ: the checks are red` is the machine giving up
  on a landing, not on the work; the card sits in that phase's queue with the reason on the
  thread, and `fix.ts --issue N --redrive` continues the same pull request once the cause is
  fixed.
- **An appraiser closes an issue without a worker.** That is the highest-yield thing the loop does.
  The `closeComment` carries a re-checkable receipt; read it rather than reopening on instinct.
- **A worker returns `already-fixed` in minutes.** It opened the file and found the fix
  already there.
- **A sizing disagreement is recorded on the issue.** The appraiser sizes the work the written
  convention implies, not the remedy the issue proposed, and says so.

## Stopping

`kill $PID` on the pid from the lock, or Ctrl+C in the foreground. The driver traps the signal and
the run is stopping from that moment: no agent starts, nothing is selected or dispatched, no merge
begins, and nothing is written to the tracker or the board except the release of the run's own
claims. Each agent goes down with its whole process group. An agent that ends under the stop was
stopped, not answered: its exit is never settled as a verdict, so it costs no attempt, earns no
comment or label, and reaches no dead-letter queue. The driver waits up to thirty seconds for the
lanes to unwind and release their claims, logs any claim it must abandon (it expires on its own),
then releases the lock. Everything durable is already on GitHub.

A signal arriving during synchronous reads is heard before a callback process starts.

A callback that is itself a driver of this collection (the knife, through `carve.ts`, started by a
size callback) is given a minute rather than an agent's ten seconds, since it has its own agent to
kill and its own claims to release. Its card moves while it runs: a standalone `carve.ts` finds the
same board pointer `card.ts` reads, so a carve nobody dispatched from the loop is still visible.

A failed turn is not lost work. An agent killed at its cap, and one that exited badly, are counted
and written on the issue, and each says the same thing there: what the lane holds is not trusted, and
anything already pushed survives. A stop and a lost lease write nothing on the issue at all, by
design; their record is the kept lane and the log. In every one of the four cases, read the issue's
pull requests before deciding what to do with the card: a redrive continues from the pushed head,
while carving or re-working starts again from nothing. `gh pr list --search <issue>` answers that in
one line.

A lane that finishes with commits no remote holds is not simply removed: they are pushed to the
issue's own branch when it has one, and otherwise the lane is kept, with any detached commits saved
under `refs/loop/rescued/issue-<n>/<sha>`, one ref per rescue, so nothing can make them unreachable. Neither the base branch nor
another issue's branch is ever published by that cleanup. `git for-each-ref refs/loop/rescued/` lists what
failed attempts left, and `git log <ref>` reads one; deleting a ref throws that attempt away.

A stopped lane keeps its worktree deliberately, for `reconcile` to judge on the next start; that is
what lets a stranded pull request resume. A lane waiting on checks stops waiting within a second.
A signal arriving during synchronous reads is heard before an agent turn starts.
A catch-up hears it on entry and after its reads, before moving the card or merging. A signal
heard after a conflicting merge leaves the lane stopped and kept, without settling the conflict
as a failed attempt or a landing dead letter.
A landing hears it on entry and after its reads: before it returns a rejected pull request to
draft or marks it ready again, before it notes a boundary waiver or parks the pull request, before
the smoke command starts, and before the merge begins. A merge or a push already running when the
signal lands is not interrupted.
A redrive hears it after reading whether its pull request is a draft, before it returns a ready one
to draft. A read that throws under a signal nobody has heard yet settles as `stopped`, in a first
attempt, a redrive, and a resumed pull request alike: the signal is heard before the throw is
recorded, so nothing is counted or sent to a dead-letter queue, and the lane is kept. A signal that
arrives later still, during the reads that recording a throw makes itself, is not heard.
A signal arriving during another lane's synchronous work, however short, is heard the same way
before a waiting stop gate lets its lane act.
The review and landing loop (`reviewAndLand`) hears it on entry, when a catch-up comes back moved,
after the review's reads, and after a landing that did not merge: before it counts a review round,
returns a pull request to draft for a reproof, writes a review, work, or landing dead letter, or
parks the issue and its pull request. A dead letter or a park the landing had already computed is
dropped with it. Two things stay uncovered. A settlement already begun is not cut in half: a dead
letter writes its comment and then its labels, with no gate between them. And a seat's own answer
settling (the failure count after a worker's turn, and a terminal verdict) keeps the check it had:
the seat's exit has made the stop flag current, so only a read just after it is exposed.
The worker pool that refills as lanes settle (`refillingPool`) hears it before it admits each
worker, whether the issue was queued at the start or returned by a refill, and before each time it
asks the refill for more, the last idle check included. It then admits and asks for nothing further,
waits for the workers in flight to settle, and ends quietly. The sweep and the sizing stage are the
pool's opening: a stop heard before it is asked for skips it, and one that lands while it runs
unwinds it like a refill, with nothing it would have returned started.
No merge begins after the signal, including one that arrives during the reads just before a merge. A
merge GitHub has already confirmed is the one exception to the stop: its record is finished (the
issue closed, the driver told, the card moved), so nobody finds a merged pull request against an open
issue.

## After a run

Verify outward-facing facts against the forge, not the log. The log is trustworthy for counters and
untrustworthy for whether GitHub actually did the thing.

```bash
gh pr list --state merged --limit 10 --json number,title,mergedAt
gh issue list --label loop/parked --state open
gh issue list --label "loop/dlq: work" --state open      # one queue per phase: appraisal, carve, work, review, landing
gh issue list --search 'is:open label:"loop/dlq: review","loop/dlq: landing"'
git worktree list | grep <worktreeRoot>          # expect none but checkouts you made yourself
```

Then decide about anything parked or dead-lettered. A dead letter keeps the reason that put it
there; removing its `loop/dlq: <phase>` label is the redrive, and `fix.ts --issue <n> --redrive`
lifts the letter, counts the redrive, and continues the pull request it left. A label removed while
a run is going is resumed by that run only when the run observes the lift (it read the tracker with
the label on, and a later refill reads it with the label gone), the issue has a pull request
waiting for a driver, and the run has room under `--limit`; otherwise the next start takes it. A
run that says nothing about a lifted letter has not resumed it: see "What is not a bug".

## Landing a parked pull request by hand

A parked pull request is finished work that the loop declined to land. Landing it is not
`gh pr merge`; the freshness rules that govern the pull master govern you too, and skipping them
is how a base branch gets broken.

For a pull request the merge boundary parked (`autoMerge` declined an approved change), use
`bun run <fix-skill-dir>/fix.ts --issue <n> --land`: it lifts only that park, re-proves and
re-reviews the pull request, and lands it through the pull master with every other gate in force,
recording the waiver on the pull request. It refuses a dead letter and every other kind of park;
for those, consider `--redrive`, which puts the issue back through the coder, the prover, the
reviewer, and the pull master. Do it by hand only when the
pipeline has already spent the issue's review budget, or when the objection is one no revision will
answer.

1. **Judge adequacy** against `prove-work-on-github`'s `references/judgement.md`: every
   load-bearing claim receipted, pinned, resolvable **on the remote**, fresh, re-checkable, on
   point, discriminating, faithful, clean, plus the deciding command CI runs actually covered.
2. **Check freshness** for each pull request:
   `git diff --name-only <capturedSha>...<remote>/<base>`. Use the SHA the proof names, not the
   current head; after a branch update the merge base is the base's own tip and the diff is
   vacuously empty. **An empty incoming set is only meaningful if you confirmed it is non-zero
   before filtering.**
3. **A global invalidator in that set means stale, full stop** unless the incoming change is
   byte-identical to what the branch already carries, in which case nothing is actually incoming.
4. **Otherwise intersect** the incoming set with the import closure of the changed files
   (`--closure <file>`), and reacquire any receipt whose covered paths were touched.
5. **Order the merges** so that a pull request touching a global invalidator (a lockfile, a
   manifest, build or lint config, or generated output) goes **last**. Landing it first invalidates
   every sibling for nothing.
6. Merge with `--match-head-commit <sha>`, confirm `mergedAt` is non-null, then close the issue
   manually and clear `loop/parked`.

`mergeable` from GitHub is not freshness. A pull request can be MERGEABLE and CLEAN while its
green check describes a tree that no longer exists: a change to the test runner can land on the
base minutes after a worker finishes, and that branch's suite would fail to import the moment it is
caught up.

## Cleaning up

Per-issue cleanup runs in the fix pipeline's `finally`, so a lane that returns removes its worktree
and any `issue-N-<scratch>` sibling whatever the outcome. Two things it does not do:

- A killed run skips it entirely, by design. `reconcile` sorts it out next start, keeping any
  worktree whose issue has an open pull request, and keeping a dirty pull-request-less worktree for
  inspection while it sends the issue to `loop/dlq: work`. A closed issue takes no dead letter, so
  its dirty worktree is not kept: what it holds uncommitted is kept under
  `refs/loop/rescued/issue-<n>/<sha>`, the worktree is removed, and the log names the ref once. The
  ref is shaped as a `git stash` entry is. Its commit holds the working tree, untracked files
  included and ignored ones not; its first parent is the lane's HEAD; its second parent holds the
  index, so a change that was staged and then edited again or deleted on disk is kept both ways.
  Every file and every link on disk has its path in that commit or is ignored; the disk is walked
  to make sure of it, since `git status` does not report every file. An ignored file, an empty
  directory, and a named pipe or a socket are in no commit and go with the worktree.
  A file marked `skip-worktree` or `assume-unchanged` is kept as it stood on disk as well, though
  `git status` reported no edit to it; the mark itself is not kept, and a marked file that was
  absent, as a sparse checkout leaves one, stays as the index held it. One whose directory has
  become a file is absent too; the commit holds the file that took the directory's place, and the
  marked file is in the second parent alone. `git show <ref>:<path>`
  reads a file as it stood on disk and `git show <ref>^2:<path>` as it was staged. To put both
  back, in a checkout of `<ref>^1` run `git stash apply --index <ref>` and then
  `git read-tree <ref>^2`. The first puts the files back; where nothing was staged it also stages
  each file that was untracked. The second sets the index to what was staged and writes no file,
  so those come back untracked. When either cannot be kept, the worktree stays with its index and
  files untouched, and each start says why. That is so when the index holds an unresolved merge,
  when git still reports a path once all of them are staged, when a marked file's name is not
  UTF-8 text, and when a file on disk is neither in the commit nor ignored. git passes over such
  a file without reporting it; the usual one sits in the directory of a submodule that was never
  checked out, where `git status` and `git add` do not look. The line names one such file and
  counts them; move them elsewhere in the worktree, or delete them, and the next start keeps the
  rest and removes the worktree. A worktree whose issue another live run claims is left alone
  entirely; that run owns it.
- A lane a run is working carries git's own lock, under the reason `loop <run id>`, from the moment
  the run takes the lane until it retires it or lets it go; `git worktree list --porcelain` shows
  it. Cleanup takes the same lock for as long as it reads, publishes from, or detaches a lane an
  earlier run left. A `git worktree lock` of your own fails there and names the run. A lock under
  any other reason keeps the loop out, so lock a lane before the loop takes it, or after it lets go.
  A killed run leaves its lock behind, and the next run reclaims it once the pid the reason names is
  gone. If that pid has since been reused by another process the lane stays kept out; clear it by
  hand with `git worktree unlock <lane>`.
- An issue's scratch folder, `<worktreeRoot>/tmp/issue-<n>`, is not the lane's and does not go with
  it. It is removed when the loop closes the issue (merged, closed, or answered), and kept while the
  issue is open, a parked or dead-lettered one included, so what an agent left there can be read.
  One whose issue was closed by anything else (a person, or a run killed between the close and the
  removal) stays until it is deleted by hand. The loop follows no link to it: if `<worktreeRoot>/tmp`
  or the folder itself is a link (or anything but a directory), or the main checkout sits inside the
  folder, it is neither made nor removed, the log line `no scratch folder for #<n>` or
  `left the scratch folder of #<n> as it is` says which, and the agents on that issue run with the
  `TMPDIR` the loop inherited. To keep scratch on another disk, put the worktree root there; the root
  itself may be reached through a link.
- Local branches from lanes that never merged are left behind. They are cheap refs rather than
  checkouts, so they cost little, but they accumulate. Prune the ones whose upstream is gone:

```bash
git fetch --prune <remote>
git branch -vv | grep ': gone]' | awk '{print $1}' | xargs -r git branch -D
```

## House rules the loop enforces, and you must too

- **Never list an agent or a bot as an author or co-author.** The reviewer treats it as a hard
  block; so should you.
- No em dashes anywhere: commits, pull request prose, code comments. Semicolons instead.
- Conventional Commits, imperative, facts only, no section headers in a commit body.
- Pull request prose describes the code, never the process. No mention of loops, agents, prompts,
  or local tooling; a reader on the forge has no idea those exist.
- The loop closes issues itself with a pointer to the pull request; never a closing keyword, which
  would close on merge before the loop records the outcome.

## When a trunk reaches the revisit cap

A carved issue (a trunk, `loop/carved`) is revisited by the knife after every child close and
whenever its tree moves; each revisit is counted in its carving record. At
`carve.maxRevisitsPerGeneration` (default 10) in one epoch (the span between two of a person's
hold removals; see the carve skill's
[`references/the-record.md`](../../carve-github-issue/references/the-record.md)) the trunk goes to
the carve dead-letter queue, `loop/dlq: carve`, and removing the label is a redrive that starts a
new epoch with the count at zero. How often a healthy trunk is revisited is unmeasured: the record makes it measurable. If trunks reach the cap
routinely, raise it in the config, or rethink the trigger (a fingerprint change that is not a leaf
close is the usual cause: a person editing children's bodies one at a time, say).
