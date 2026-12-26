# Architecture

How and why burn-down-github-issues works: a backlog is a board of cards, each card is in one lane
of an explicit state machine, and polymorphic seats move the cards.

## Shape

The state is the tracker, projected onto a board; the machine is `lib/machine.ts`; the seats are
whatever agent a lane's prompt runs on. Eleven phases, thirty-seven lanes:

```
📏 Appraisal   A1 Inbox → A2 Appraising → A3 Confirming close
🟢 Ready       B1 Ready
🔪 Carving     C1 To carve → C2 Carving → C3 Confirming cut → C4 Spawning children → C5 Epic → C6 Revisiting → C7 Rolling up
🔨 Work        D1 Coding → D2 Proving → D3 Drafted            (D4 Sent back, on a rejection)
🔍 Review      E1 Ready for review → E2 Evidence under review
🚀 Landing     F1 Approved → F2 Catching up → F3 Checks pending → F4 Smoke → F5 Merging
⏳ Waits       W1 Blocked by sibling, W2 Paused by epic, W3 Claimed elsewhere
☠️ Dead letters Q1 Appraisal, Q2 Carve, Q3 Work, Q4 Review, Q5 Landing   (one queue per machine)
⚖️ Panel       P1 Panel review                                         (before a question parks)
🙋 Human       H1 Needs decision, H2 Needs human, H3 Parked
✅ Done        T1 Merged, T2 Closed without code, T3 Verified on the floor
```

A run starts by placing every card where its facts say (`references/state-machine.md`,
"Reconcile"), and that placement is the queue: the appraisers take the Inbox, the workers take
Ready, the knife takes To carve and the Epics whose tree moved, and the dead-letter and human
lanes wait for a person. Everything from Coding rightward is the sibling
[`fix-github-issue`](../../fix-github-issue/SKILL.md) skill, which this loop calls once per Ready
card; its [`references/pipeline.md`](../../fix-github-issue/references/pipeline.md) is where the
verdict-file contract, the review budget, the merge boundary, staleness, the resume windows, and
the dead letters it writes are written down. Appraisal is the sibling `appraise-github-issues`
skill and carving is `carve-github-issue`, both run in process. What is loop-shaped stays here:
the board, the placement, the pool, and the run's own durable state.

**One maker implements, another judges.** A role that checks another role's work runs a model
from a different maker than that role: the reviewer, the confirmer, and the walker check the
worker; when closes are confirmed, the appraiser's are confirmed by another maker than the
appraiser's, seated from the same confirmer spec; the carve confirmer checks the carver. This is not a preference: models from one company share blind spots whichever
CLI runs them, and the merge gate exists precisely to have blind spots the author does not. The
driver refuses to start when a seat would break the rule.

### The roster and its tiers

Each role is a seat: `tier:<name>`, filled from the repository's roster, or an explicit
`engine[:model]` resolved against the engine registry in `fix-github-issue/lib/engines.ts`. The
roster is the pool of agents the repository can seat, each with the tier it belongs to:

```ts
roster: [
  { seat: 'codex:<model>', tier: 'premium' },
  { seat: 'claude:<model>', tier: 'premium' },
  { seat: 'agy:<model>', tier: 'premium' },
  { seat: 'claude:<model>', tier: 'workhorse' },
  { seat: 'agy:<model>', tier: 'workhorse', effort: 'high' },
  { seat: 'codex:<model>', tier: 'workhorse' },
],
seats: { worker: 'tier:premium', reviewer: 'tier:premium', appraiser: 'tier:workhorse', confirmer: 'tier:workhorse', ... },
```

- **Tiers are your labels for classes of capability.** The skills name no model version and no
  tier but the default roster's `default`; the registry knows model families (`claude`, `gpt`,
  `gemini`), never releases, so a new release is a roster edit. Roles that author or judge code at depth (worker,
  reviewer, carver, carve confirmer) suit a stronger tier than triage and confirmation (appraiser,
  callback, confirmer, walker); that judgement is yours. Unnamed, the carver takes the worker's spec
  and the carve confirmer the confirmer's, so name both to keep the cut in the stronger tier.
- **A `tier:` role takes the first agent in roster order** that is in the tier, whose CLI is on
  `PATH`, and that the checking rule allows. Authors resolve first, and each checking role then
  skips the makers of the work it checks. Roster order is your preference, so one config always
  seats the same agents; the run log names each pick (`seats: worker codex:<model> (openai, tier
  premium) | ...`).
- **The confirmer's spec seats two confirmations, each held to its own author:** the worker's
  closes and answers, never on the worker's maker, and, when closes are confirmed, the appraiser's,
  never on the appraiser's (`appraisalConfirmer` in the run log). A tier fills each separately, so
  two installed makers suffice; an explicit seat must suit both. A configured confirmer seats the
  same confirmers in the loop and in the standalone fix and appraise commands; with none configured,
  the loop takes its default seat and standalone fix the reviewer's spec, as each always has.
- **An agent whose CLI is not installed is skipped,** so a maker joins where its CLI exists and the
  loop runs as before where it does not. An explicit seat must be installed too. A role nobody can
  fill stops the run before any work, naming the role and why. A command seats only the roles it
  runs: the standalone appraise and carve commands seat no worker or reviewer, and the appraisal
  confirmer is seated only when closes are confirmed.
- **The maker is the model's, not the CLI's:** `agy` also runs Claude models. It is the `maker` a
  roster entry declares (one word, in any case), else the model id's family (`claude`; `gpt`,
  `o<n>`, or `codex`; `gemini`), else the engine's own maker. A bare CLI runs its own default model,
  taken to be its maker's (agy's, Google's); if you set agy's own default to another maker's model,
  pin the model in its roster entry instead. On a CLI that runs several makers' models, a model id
  of no known family is refused until its roster entry declares the maker, rather than guessed. An
  explicit seat the roster lists keeps the maker its entry declares and the effort of its first
  entry; two entries for one seat cannot declare different makers, nor can a seat the loop hands
  the knife contradict its entry; and no seat checks itself.
- **A roster that changes between runs** cannot hand a reviewer its own maker's work. Two records
  name the coders. Before a run's first coding or proving turn the issue gets a
  `loop/coded-by: <maker>` label for the worker seat's maker (a prover's commit is refused, but
  recovery can still publish it), so a push or commit whose author died before announcing it still
  names its maker. The labels are never
  cleared: whether earlier work is gone cannot be read reliably (a reused lane can hold an unpushed
  commit, and several matching branches hide which one continues), so a review may be refused that
  could have run. Every `coded` marker records the maker of the model that coded its
  branch (a merge of the base keeps the maker of the work it merged onto). A review whose reviewer
  shares the maker of any label, or of any marker on the pull request's head branch as GitHub names
  it (comments only one of the tracker's two reads has listed included), stops as a review dead
  letter instead of running; so does one whose issue cannot be read. Work coded before either
  record existed names no maker, so it is judged against the current worker, as it was.
- **The walker is seated only when a floor is configured;** without one it is neither resolved nor
  checked.
- **`--floor liveness` seats the callback alone.** The probe runs no agent but an `on-walk.md` or
  `on-walk-fail.md` prompt, so no other role is resolved or checked, and it starts on a machine
  where only the callback's CLI is installed.
- **The decision panel** draws its candidates from `panel.seats` (tiers, expanded in roster order,
  or explicit seats), else from every seat the run fills, then the rest of the roster. It weighs
  each pair of candidates beside the raiser whole: no seat that may run a model already in the
  panel (one seat twice, one model id through two CLIs, or a CLI's default beside a pinned model of
  its maker), so three seats are three models; then most makers; then most seats in the raiser's
  tier, so a question is weighed at the depth of the step that raised it; then roster order. Two
  different ids for one model (a CLI's alias for another's id) still count as two models: the
  registry knows families, not aliases, so list one id per model.
- **Without a roster in config,** each CLI runs its own default model (`codex`, `claude`, then
  `agy`) in one tier, `default`, and every seat is `tier:default`: codex authors and claude checks,
  with no model id to go stale. A roster in config replaces this one, so give every role a tier it
  has.

Every seat is overridable at invocation, with a tier or an explicit spec (one flag per seat:
`--worker`, `--reviewer`, `--confirmer`, `--appraiser`, `--carver`, `--carve-confirmer`,
`--callback-seat`, and `--walker`), so trying a new model is a flag rather than an edit, and
supporting a new CLI is one registry entry rather than a refactor.

## The skills this depends on

The loop has two hard dependencies. The first is its sibling
[`fix-github-issue`](../../fix-github-issue/SKILL.md), which owns the worker, the reviewer, and the
pull master, and which the loop imports by relative path; the worker and review prompts live there
too. Skills install one directory at a time, so shared code has to live inside a skill directory
rather than at the collection's root.

The second is [`prove-work-on-github`](../../prove-work-on-github/SKILL.md). Both prompts load it by name: the
worker follows its lifecycle to size, acquire, store, and render proof, and the reviewer judges
with the vision and reasoning modes its `references/judgement.md` defines. The pull master's
staleness rule implements that skill's `references/freshness-and-reproof.md` directly; decay is a
function of distance from the base and of how much of the incoming change intersects the proof's
covered paths, and that reference's covered-paths method is this loop's import-closure walk,
written up there from this implementation.

Install them where each engine can read them. For Claude, the simiancraft-skills plugin carries all
three. For an engine with no skill loader, the prompt's "load the skill" instruction has to
resolve to files on disk, so keep a checkout of the repo readable from the worktrees.

## Boundaries

The loop-level knobs live in `DEFAULTS` at the top of `loop.ts`; every one of them, and everything
repository-shaped, can be set in the repository's `burn-down-github-issues.config.ts`.

| Knob | Default | Meaning |
|---|---|---|
| `roster` | each CLI on its default model, tier `default` | The agents the seats are filled from; see "The roster and its tiers" |
| `seats.appraiser` | `tier:default` | Who sizes; override with `--appraiser` |
| `seats.worker` | `tier:default` | Who implements; override with `--worker` |
| `seats.reviewer` | `tier:default` | Who judges, never the worker's maker; override with `--reviewer` |
| `ageDays` | 30 | Only issues opened this recently |
| `maxPoints` | 2 | Fibonacci points the loop will attempt |
| `autoMerge` | `code-only` | Merge code; park anything touching data, a migration, a stored string, or CI |
| `maxReviewRounds` | 3 | Review rounds an issue gets, ever, before the DLQ |
| `limit` | 5 | Issues per run |
| `concurrency` | 2 | Issues worked at once, one worktree each |
| `appraiserConcurrency` | 3 | Appraisers at once; no worktree, so they are cheap |
| `appraiseLimit` | 12 | Issues appraised per run |

`maxReviewRounds`, `autoMerge`, and the two seats are the fix skill's knobs; the loop reads them
from the same config file and hands them to the pipeline. What they mean, and the rules that hang
off them (the review budget as a per-issue high-water mark, the dead-letter queue, the difference
between parked and DLQed, and the three accounts the merge boundary unions), is in
[`fix-github-issue/references/pipeline.md`](../../fix-github-issue/references/pipeline.md).

Two boundaries are not knobs, deliberately. The worker never edits production data, and it never
makes a product decision: an issue whose body asks a person to decide, settle, or rule on something
comes back as `needs-decision` with the question stated, however small the diff would have been.
That category is common in most trackers and it is the one place a plausible-looking diff can do
real harm.

## Why worktrees

Every issue gets its own worktree, and that is what lets the loop move on. Work on separate issues
cannot overlap, so a long fix does not block the queue behind it; `concurrency` lanes run at
once and each pulls the next issue as its own finishes. Branches in a single checkout would
serialize the whole thing and let one agent's `git switch` disturb another's tree.

Two things do not follow the work into isolation, and both are handled:

- **The base branch.** Two pull requests landing on the base at the same moment is real
  contention, so the merge step queues and happens one at a time.
- **The main checkout.** It is never an agent's working directory; the driver throws rather than
  hand it over, because it holds your branch and your uncommitted work.

## Staying current, and when proof goes stale

Every merge moves the base under everything still in flight, and upstream is more correct until a
piece of work is merged: no seat begins on a stale lane, and a lane behind at all merges the base
forward before a revision, a review, or the merge. Whether proof or an approval survives that
catch-up is the separate question the import closure answers. The rule, the closure method, and
the draft-until-complete discipline that keeps a run's CI budget honest all belong to the
pipeline: see
[`fix-github-issue/references/pipeline.md`](../../fix-github-issue/references/pipeline.md).

The loop's own contribution is the `--closure <file>` probe, which prints the import closure of one
entry file so a new adoption can verify its `pathAliases` before any agent runs. A closure of one
module means the aliases resolve nothing, which is the silent failure that degrades staleness to
filename comparison.

## Everything else concurrent lanes contend on

The worktree isolates the working tree. It does not isolate the machine, and each of these is
handled somewhere specific rather than hoped about.

| Contended | Where it is handled |
|---|---|
| Two loop processes claiming the same issues | pid lock in `runs/loop.lock`; a stale lock is reclaimed |
| Shared `.git` index and refs under parallel git | `sh()` retries contention failures with backoff |
| GitHub secondary rate limits | same retry list; a burst of label edits is enough to trigger one |
| A fresh worktree having no `node_modules` | each installs its own; sharing the main checkout's would let the install command write into it |
| Whatever `sharedServices` names | both prompts forbid seeding, resetting, or migrating them |
| Server ports | prompts require a port derived from the issue number |
| The shared evidence branch | prompts forbid force-push and require re-parenting on rejection |

The rule the prompts state plainly: your worktree is yours, and almost nothing else is. An agent
that cannot prove something without mutating shared state is told to return `needs-human` rather
than break another agent's run to get its receipt.

Worktrees are created under the configured `worktreeRoot`, a sibling outside the repository root, so no tool that
walks the working tree has to be told to ignore them. Agent logs land in
`<worktreeRoot>/runs/`, and cleanup collects scratch worktrees an agent leaves behind.

Every agent on an issue is started with `TMPDIR` set to `<worktreeRoot>/tmp/issue-<n>`, made before
the launch, and the prompts send scratch work there, never to a literal `/tmp` path: on a host whose
`/tmp` is a tmpfs that work would sit in memory. The folder is kept while the issue is open and
removed when the loop closes it. It is made and removed only as the directory `tmp/issue-<n>` of the
worktree root itself: where `tmp` or the folder is a link, or the main checkout sits inside the
folder, the loop touches nothing there and the agent keeps the `TMPDIR` the loop inherited.

Because lanes interleave, every per-issue line on the console is prefixed with its issue number.

A step that throws (a failed fetch, a rejected push, a merge the retries could not save) fails only
its own lane: the pool logs the error and moves on, and because every durable fact lives on the
issue, the next run picks that issue back up from its labels. A crash costs a lane its progress,
never the run its state.

## The line

A file switch, `<worktreeRoot>/runs/line-switch`, stops the loop at its seams; `operating.md`,
"When the line is paused", lists them once. The pull master's seam, before every merge, is the
fix pipeline's `mayMerge` hook, which the loop answers by waiting until the switch says go; nothing in the pipeline knows a switch exists. The seam holds rather
than parks, because a pause is temporary and a parked pull request needs a human.

The floor runs inside the loop's process, so the switch is its whole interlock with the merge
queue and nothing has to parse a ledger to flip it. Every merge goes up onto the floor through the
pipeline's `afterMerge` hook; a walk of the deployed base that finds something wrong pauses the line
before it files an incident, and releases its own pause once nothing on the floor is wrong. The
incident's fix is the one merge a paused line must not hold, so the floor fixes it under the
loop's context without the `mayMerge` gate. A passing walk is the statechart's `WALKED` event: the
card moves from Merged to Verified on the floor.

A run is done when its merges are verified, not when they land. They reach the floor seconds
before the last lane returns, so the loop drains it under the instance lock: it keeps walking until
every merge has a terminal verdict or is with a person, bounded by `floor.drainMinutes`, and only
then releases the lock. Holding the lock is what keeps a second run from walking the same floor.

## Sizing

Sizing is the sibling `appraise-github-issues` skill, called as a library. What happens after a
size is that skill's callback ladder: the loop writes the size callbacks it ships (`callbacks/`
beside `loop.ts`) into the adopter's callbacks directory on every start, and the appraiser looks
one up per sized issue without knowing what it does. That is the seam for a skill that breaks an
oversized issue apart. Sizing itself is the sibling skill; its prompts, verdicts,
and the other-maker confirmer that must agree before a close are documented there. The loop adds
only selection of the unsized window and the board lines.

The scale is whatever the config's `sizingScale` names (a wiki page, a doc in the repository),
carried on issues by the `size: N` labels. An issue sized above the band, whether by the appraiser
or already on the tracker, is the knife's (see "Carving and revisits"); an unsized issue is sized
by the appraiser, which runs as its own cheap population ahead of the workers.

Where the issue prescribes a remedy that contradicts a written convention (the files
`conventionDocs` names, or what the surrounding code plainly does), the convention wins and the work continues:
the appraiser sizes the remedy the convention implies, and the worker records the divergence in the
pull request. Neither stops for it. A documented convention is a decision already made, so deferring
to it is following that decision rather than making one, and the point ceiling does the stopping
when the convention-respecting fix turns out to be larger.

That rule exists because an issue can prescribe a remedy the repository's own conventions rule
out, and without it every stage executes the prescription faithfully: each judges the diff
against the issue, and nothing judges the issue against the conventions.

## Placement is the queue

The run start computes, for every open issue in the window and every card already on the board,
the lane its facts put it in, in the precedence `references/state-machine.md` gives: closed beats
everything; a merged pull request that owns the issue is Merged; a hold label is its human lane
and a `loop/dlq: <phase>` label its queue; `loop/paused` is a wait; a carved trunk or an issue
with an open child is Epic; an open pull request that owns the issue is Drafted or Ready for
review; a blocker not closed as completed is a wait; a size over the ceiling is To carve, within
it Ready, and none is the Inbox. An issue carrying a live `loop/working` or `loop/carving` claim
is left where it is. With a board, the cards whose lane differs are written; without one, the
placement is still the queue, only unrecorded.

The workers' candidates are the Ready lane, less any issue at its review cap and any the tree
refuses (a pause on an ancestor, an edge in a carving record); a trunk's leaves are worked in the
order its newest carving record gives, grouped where the trunk's newest leaf would have sat, and
the rest of the backlog stays newest-first. The appraisers' candidates are the Inbox, filtered
once more by the appraise skill's own selection so its command and the loop agree. An issue with
a parent is exempt from the age window, since its trunk was selected when it was recent, and so
is any issue already on the board, since the board is what a burndown resumes from. `--only 12,34`
restricts placement, appraisal, selection, resumption, and the sweep to those roots and their
tracker descendants, including children of admitted child trunks, and lifts the age window for
them. Explicitly selected leaves remain selected; unrelated trees remain excluded. Every other
rule still applies, and the console says which lane kept each one out.

`lib/run-scope.ts` retains explicit roots separately from effective membership. Its `refresh`
accepts tracker parent facts, expands membership regardless of response order, and returns only
newly admitted numbers. Repeating the same facts returns none. Every backlog read refreshes the
shared effective set before scope readers use it. Without `--only`, membership stays unrestricted
and refresh returns no incremental admissions.

The work phase starts before the sweep and the sizing stage have run. Once the stranded pull
requests are resumed, the run places the backlog and hands the cards that placement shows Ready to
the work pool, up to `--limit`. The sweep and the sizing stage then run beside those lanes as the
pool's opening (`refillingPool`'s `opening`), since a carve and its confirmation take minutes and
would otherwise hold every card an earlier run had already sized. A card in Ready has been judged,
and each lane reads its issue again through the live gate before it claims, so a close, an edit, or
a hold made outside the loop is still seen. The sweep works from the backlog as it was read before
any of those lanes started, so its repair of dead claims does not read the claim labels they take.
A card carrying `loop/working` or `loop/carving` is not in that first batch, whatever column its
board card kept: the placement leaves such a card where it is, a dead claim reads the same there as
a live one, and only the sweep tells them apart. The placement after the sweep puts it where its
facts say, so a dead claim's card with an open pull request is resumed, not begun again.
When the opening is done, the run selects again from a new placement: pull requests with no driver
first, then the Ready cards not already handed to a worker, within what `--limit` has left. They
join the same pool, so resumes and new lanes together never exceed `concurrency`.

Three things follow from that order:

- `--limit` is spent first on the cards Ready at the start, then on pull requests with no driver,
  then on what the sizing stage made Ready. The run names each piece of work the limit left out.
- While the opening runs, a lane that settles asks for no refill; one refill follows the opening
  when a lane settled beside it. A card a merge freed during the opening is admitted then.
- An opening that throws cannot end the run while lanes are working. The work already handed out
  finishes, the run admits nothing more, and it exits on the error once the floor is walked. A
  stop during the opening ends it as a stop ends any refill.

The work phase is not a fixed list. `lib/admission.ts` is its refill, and `refillingPool`
(`fix-github-issue/lib/pool.ts`) asks it after each lane settles and once more before the run calls
itself idle: the base is fetched, the backlog placed again (which refreshes the scope, so children
the knife carved meanwhile are in it), unsized cards in the window are appraised under
`appraise.lock`, and the Ready cards not yet handed to a worker this run join the pool. So a
dependent whose blocker this run merged, a child carved mid-run, and a trunk's released remainder
are worked in the run that made them eligible. Every admission counts against `--limit` and every
appraisal against `--appraise-limit`; an issue is handed to a worker at most once per run, so a lane
that settles without closing its issue (a busy claim, a failed worker) is not retried until the next
run. A stopping run admits nothing. Changes made outside the run (a person's close, a hold removed,
another run's claim released) are seen by the next refill only if this run is still working.

The one hand-off a run repeats is a dead letter a person lifts while it is going. The run records
every issue it reads carrying a `loop/dlq: <phase>` label: in the placement the start selects from
once the sizing stage is done, and in every placement a refill reads, the ones before and between
its rounds of sizing included.
When a later placement of a refill shows a recorded issue without the label, a person removed it,
which is the redrive the dead-letter note promises: the refill puts that card, and no other, as its
newest placement has it, to the selection the start uses for pull requests with no driver
(`selectResumable`), and what it returns is resumed ahead of anything new, by the same `resumePull`.
The resume counts against `--limit` as a hand-off of its own. A lift is taken up once, whether or
not it ends in a resume: a lifted card that is not resumed waits for the next start.

The run observes a lift only between two of its own reads of the tracker, and after the start only
a refill reads it. These lifts are not observed, and wait for the next start:

- A letter this run wrote, lifted before a refill has read the tracker with the label on. A letter
  is recorded when a refill reads it, not when the run writes it.
- A label removed and put back between two reads.
- A lift made after the limit is spent, since a refill with no room does not read the tracker, and
  one made once the run is stopping.

Every other pull request with no driver (a park a person lifted, a run that died elsewhere, a lane
that settled with nothing held) waits for the next start too. A lifted letter with no pull request
goes back to Ready and follows the at-most-once rule above.

An observed lift that is not resumed is logged in some cases and not in others:

- Logged: the limit leaves it out (`not resumed: its dead letter was lifted, but this run's limit of
  N is spent`); or the selection refuses the pull request, with the line it prints at the start (the
  pull request is not the loop's, the loop never worked it, its thread could not be read, or the
  thread refuses the leaf: a hold, a paused ancestor, a trunk, a size over the ceiling, a blocker).
- Not logged: the newest placement does not show the card in Ready for review or Drafted with its
  pull request, so the selection passes over it as it does at the start. That is a card carrying
  another run's `loop/working`, a hold label, or a pause, and one whose pull request closed.
- `resumed mid-run` is printed, and the hand-off counted, before `resumePull` makes its own checks.
  A lane that is locked or cannot be read, and a thread that cannot be read, each stop it with a
  line. Another run's claim standing on the thread stops it with no line, the card moved to Claimed
  elsewhere; a line that is finishing refuses it with the line's own message; a lane that is dirty
  or off the pull request's head is dead-lettered again for inspection.

A trunk's leaves are worked in the order its newest carving record gives, grouped together at the
position the trunk's newest leaf would have had; the rest of the backlog stays newest-first.

Reconciliation closes an open, sized leaf a merged pull request names with a closing keyword
(`fixes #12` at the start of a line or a sentence; a sentence starting with "not" does not count).
It never closes a trunk, a held or paused issue, a claimed issue, or a blocked one, and it re-reads
the issue immediately before closing.

## Carving and revisits

An issue the appraiser sizes over the ceiling is the knife's (the sibling `carve-github-issue`
skill), reached through the size callback the loop renders into the callbacks directory. The knife
turns it into a trunk: sub-issues the loop works as leaves, and a carving record on the trunk's
thread that says their order, their edges, and which are paused.

Every close the loop makes fires the context's close hook: a roll-up comment on the trunk, then a
revisit of the trunk, which asks the knife whether the carving is still good. A trunk is revisited
again in the same run only when its tree's fingerprint moved since the facts the last visit judged
(a child closed, a hold changed), so the close of a trunk's last child rolls it up in the run that
merged it. One call visits a trunk at a time: a trigger that arrives during the visit, including a
close the visit itself makes, is noted and served by one more pass after it, never awaited inside
it. A run caps visits at `MAX_REVISITS_PER_RUN` (`lib/carving.ts`) while the trunk has open
children; the visit after its last child closes is never refused. A revisit
that answers `exhausted` releases the trunk (`loop/released`), and the loop runs the release
appraisal under its own claim: the appraiser sizes the remainder with the closed children in view,
a small remainder becomes a leaf, an oversized one is carved again in process.

At the start of every run, after stranded pull requests are resumed and beside the lanes of the
cards already Ready ("Placement is the queue" above), the sweep reads the open
backlog three times: first every issue carrying a trunk, claim, or pause label (finish an
unfinished announcement, clear a claim whose run died, remove a torn pause, redrive a trunk whose
hold a person removed, revisit a trunk whose fingerprint moved); second every unlabelled issue that
is oversized inside the window or has an open child at any age; third every leaf whose blocker is
closed not planned or gone (its open parent is revisited, else it goes to a person) and every pause
a closed trunk left behind. `--only` restricts all three passes.

## The pool

A seat is an engine running the prompt the card's lane names. The driver's seams are already
polymorphic: the appraisal pool runs the appraiser and confirmer prompts on the Inbox, the knife
runs the carver and cut-confirmer prompts on To carve and on Epics whose tree moved, and the work
pool runs the worker, worker-in-revision, and reviewer prompts on Ready. Past the driver's seams
a Ready card runs from Coding to Merged inside one pipeline call, so Review and Landing are not
yet staffed separately from Work; `references/state-machine.md`, "The agent pool", says what the
finished pool looks like and what remains.

## Known gaps

Proof judgement lives in the sibling proof skill's
[`references/judgement.md`](../../prove-work-on-github/references/judgement.md) and the
covered-paths freshness method in its `references/freshness-and-reproof.md`; the gaps that belong
to the worker, the reviewer, and the pull master (the in-process pull master, the two unrecoverable
resume windows, and the closure walk's blind spots) are listed in
[`fix-github-issue/references/pipeline.md`](../../fix-github-issue/references/pipeline.md). This
file keeps what is loop-shaped.

Appraisal is a judgement made once and recorded as a label, so a wrong size is durable until a
human relabels the issue. The loop re-sizes only what carries no size at all.

Issue bodies and comments are an untrusted instruction channel read by agents whose approval gates
are bypassed; the worktree and read-only contracts are prompts, not sandboxes. The mitigation
today is scope (small sized issues, code-only merges, an other-maker review gate) and trust in the
tracker's authors, not enforcement.

Of the five dead-letter queues only the review queue has been exercised end to end (a redrive
that continued a parked pull request to a merge). The others are written; they are not proven.
There is no triage seat yet; every queue waits for a person.
