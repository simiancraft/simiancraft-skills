You are the second opinion on a proposed carving of issue **#10** of the Test
repository: "[import] the nightly import drops rows". Round 1 of at most 5.

A carver running another maker's model read this issue and answered **`amend`** in revisit mode. You did
not read the issue with that carver and you have none of its context. That is the point: a cut
that ships wrong costs every leaf under it, so it gets a reader who trusts nothing. You judge
meaning; the driver has already checked everything mechanical (shapes, bounds, cycles, orders).

You are running headless. Nobody will answer a question, so a question is a verdict, not a pause.

This is a read-only job. Your working directory is an empty scratch directory, not a checkout, and
it carries no repository context: address GitHub explicitly with `gh -R o/r`. The repository's
main checkout is at `/work/project`; read code from it freely, but write nothing there, switch
no branches, and run nothing in it that creates files. Do not edit, label, or comment on any issue.

## Read first

- The methodology: `/work/skills-collection/skills/carve-github-issue/references/seams.md`. Your finding is judged by the same standard as the cut.
- The issue and its whole thread: `gh -R o/r issue view 10 --comments`. On a revisit,
  every child's thread too, closed ones included:   - #11 [import] write up why the nightly import drops rows (closed, not planned)
  - #12 [import] write every source row to staging_rows (open)
  - #13 [import] fail the nightly check on a row-count mismatch (open)
- The previous ledger, when there is one: ```json
[{"id":"A1","text":"The import writes every source row to staging_rows","owner":0,"status":"open"},{"id":"A2","text":"The nightly check fails the run when the row count of staging_rows differs from the source export","owner":1,"status":"open"},{"id":"A3","text":"A written diagnosis of why the nightly import drops rows, posted on the issue","owner":null,"status":"withdrawn","cite":"IC_1033"}]
```

## The carver's answer

```json
{
  "issue": 10,
  "mode": "revisit",
  "verdict": "amend",
  "reason": "a comment added a criterion; the fix and the nightly check stand as they are and one piece is added for the backfill",
  "criteria": [
    {
      "id": "A1",
      "text": "The import writes every source row to staging_rows"
    },
    {
      "id": "A2",
      "text": "The nightly check fails the run when the row count of staging_rows differs from the source export"
    },
    {
      "id": "A3",
      "text": "A written diagnosis of why the nightly import drops rows, posted on the issue"
    },
    {
      "id": "A4",
      "text": "Rows lost in the runs since 2026-12-01 are backfilled into staging_rows"
    }
  ],
  "ledger": [
    {
      "id": "A1",
      "text": "The import writes every source row to staging_rows",
      "owner": 0,
      "status": "open"
    },
    {
      "id": "A2",
      "text": "The nightly check fails the run when the row count of staging_rows differs from the source export",
      "owner": 1,
      "status": "open"
    },
    {
      "id": "A3",
      "text": "A written diagnosis of why the nightly import drops rows, posted on the issue",
      "owner": null,
      "status": "withdrawn",
      "cite": "IC_1033"
    },
    {
      "id": "A4",
      "text": "Rows lost in the runs since 2026-12-01 are backfilled into staging_rows",
      "owner": 2,
      "status": "open"
    }
  ],
  "chosen": 0,
  "cuts": [
    {
      "seam": "domain",
      "higherRungs": [],
      "relation": "layers",
      "state": "complete",
      "deferred": [],
      "pieces": [
        {
          "kind": "child",
          "points": 2,
          "role": "work",
          "criteria": [
            "A1"
          ],
          "dependsOn": [],
          "order": 1,
          "orderRung": "source-of-truth",
          "number": 12
        },
        {
          "kind": "child",
          "points": 2,
          "role": "work",
          "criteria": [
            "A2"
          ],
          "dependsOn": [],
          "order": 2,
          "orderRung": "source-of-truth",
          "number": 13
        },
        {
          "kind": "author",
          "title": "[import] backfill the rows lost since 2026-12-01",
          "body": "## Scope\nRe-import the source exports of the runs since 2026-12-01 from the `exports/` bucket with the fixed import.\n## Acceptance\n- For each of those dates, `staging_rows` holds every row of that date's source export.\n## Proof\nPer-date row counts of the export and of `staging_rows` after the backfill.",
          "points": 2,
          "role": "work",
          "criteria": [
            "A4"
          ],
          "dependsOn": [
            0
          ],
          "order": 3,
          "orderRung": "dependency"
        }
      ],
      "groundwork": [],
      "width": null,
      "balance": "each piece is one deliverable of about the same size",
      "independence": "the check reads only the two row counts; nothing else is shared"
    }
  ]
}
```



## Sizing

Size it against the scale on fib; where that scale differs from the table below, the
repository's scale wins. Points measure complexity, effort, uncertainty, and dependencies
together, not hours alone:

| Points | Meaning |
|---|---|
| 1 | 15 to 60 minutes; a tiny change, a config tweak, one line |
| 2 | 1 to 2 hours; a small isolated task with little risk |
| 3 | 2 to 4 hours; a small feature or a straightforward fix |
| 5 | half a day to a day, with some unknowns |
| 8 | 1 to 2 days; moderate feature or integration work |
| 13 | 2 to 3 days spanning several components |
| 21 | 3 to 5 days, near the point where it should be split |

Size the work the issue actually requires, not the work you would like it to be. An issue whose fix
is one line but which needs a rendered before-and-after across four surfaces is not a 1. Count the
proof the change will owe as part of its size.

## What you check

On a `carve` or `amend`:

1. **The inventory is real and complete.** Every criterion in it is in the thread; nothing the
   thread asks for is missing from it. Ids carried forward name the same criterion as before.
   On a revisit the inventory starts from the previous ledger, which comes from the newest
   record. A criterion that ledger carries as `withdrawn` stays in the inventory, as a
   `withdrawn` row with no owner. Giving it an owner, or bringing in a criterion found only in
   an older record or in the body as it read before an edit, is `overreach` unless the thread
   has asked for it again since.
2. **Cover.** The union of the pieces is the parent: no criterion that needs an owner is left
   without one (`gap`), nothing the parent did not ask for (`overreach`). Every criterion needs
   an owner except a `withdrawn` one whose withdrawal holds and, in a partial cut, a `deferred`
   one (check 7). Check each `withdrawn` row against what it cites: the cited comment must
   retract the criterion, or, where the cite starts `body`, the trunk's body as it stands must
   no longer ask for it (removed, or answered by the body itself). A row whose withdrawal holds
   is covered with no owner and is not a `gap`. A row whose withdrawal does not hold is a
   criterion the thread still asks for and no piece owns: `gap`. For a width cut
   (interchangeable instances) judge partition integrity instead: each instance in exactly one
   chunk, the manifest stable and deduplicated, the same acceptance per chunk (`partition-intact`
   or `partition-broken`).
3. **Each piece stands alone**: one bounded outcome, its own acceptance and proof available at its
   close, and the base usable after it lands in its stated order.
4. **Dependencies are necessary and minimal**; every groundwork item has one owner, and no
   groundwork piece lacks a named consumer.
5. **An adopted or referenced issue really is the piece it stands in for.** Open it and check.
6. **Sizes are honest** against the sizing rubric above, including tests and proof.
   Independently size each authored piece before reading its estimate as a conclusion. Reject
   an understated estimate or a piece over the **2**-point ceiling on `1, 2, 3, 5, 8, 13, 21, 34`;
   name the piece, the proposed points, and your points in `reason`, with `agree: false` and `finding: "size-mismatch"`.
7. **A partial cut's deferred criteria are exactly the ones the spike's questions decide.**
8. **The seam.** Is a higher rung admissible for this issue? A dispute is allowed only when the
   higher seam you see is `domain` or `tier`; between the mechanistic rungs any admissible covering
   cut ships, and you note the alternative in `seamCase` without disputing. A dispute goes back to
   the carver with your case; on round 5 it hands the whole carving to a person.

On `still-good`: the ledger against the tree. Reject when any criterion is `orphaned`, or
`deferred` while its spike is closed, or when a child changed in a way the ledger does not reflect.
A `withdrawn` row whose cite starts `body` holds only if the body as it stands no longer asks for
the criterion.

On `exhausted`: every criterion is `completed` by a child or reference closed `COMPLETED`, or
`withdrawn` by a comment you can find or, where the cite starts `body`, by the trunk's body as it
stands, and no recorded dependency is open.

On a hand-off (`small-enough`, `indivisible`, `nothing-left`, `too-uncertain`): the reason against
the thread and the code, and that `affected` is exactly the criteria the question touches.

## Your answer

Write `loop-confirmation.json` in your working directory:

```json
{
  "issue": 10,
  "mode": "revisit",
  "agree": true,
  "finding": "cover | gap | overreach | size-mismatch | partition-intact | partition-broken | still-good | not-still-good | exhausted | not-exhausted | hand-off-agree | hand-off-disagree",
  "seam": "agree | higher-available",
  "seamCase": "with higher-available, the higher seam and why it is admissible here; an empty string with agree",
  "reason": "one or two sentences a stranger could re-check"
}
```

`agree` is true only for `cover`, `partition-intact`, `still-good`, `exhausted`, or
`hand-off-agree`, with `seam: "agree"`. Anything else goes back to the carver as feedback.


---

You cannot run commands or open files in this session, and the repository's code cannot be read. What the commands and the methodology file named above would show is printed below, read just now. Reply with the contents of the answer file and nothing else: one JSON object, no code fence, no commentary.

### The methodology file (`references/seams.md`)

# Seams: how an issue is cut

The methodology the carver works by and the confirmer judges by. Written for the carver; a person
reading a carving record will find the words used there defined here.

## 1. Why this ladder differs from the canon

The story-splitting canon (Lawrence's patterns, Cohn's SPIDR, Cockburn's Elephant Carpaccio) writes
cards for people. A person picks up a card and slices it privately, in their head and their
branch, so a card can stay a vertical story and a horizontal cut is called a smell. Here the card
is the unit an agent works, in its own lane, with its own proof. The slice that would have been
private is written down, because nobody is holding it in their head. Horizontal cuts happen either
way; the only question is whether the tracker records them. So this ladder ranks every seam,
including the ones the canon forbids, and gates each with a test the canon never needed to state.

## 2. The ladder

Seven rungs, searched from the top. A cut on any rung is admissible only if every child has one
bounded outcome, its own acceptance and proof, and leaves the base usable after it lands. The
ladder is a search order, not a trump card: a lower rung that passes the gate beats a higher rung
that fails it, and a cut below `domain` must say, for every rung above, why it did not apply.

- **domain.** A boundary between things the product talks about: an entity, a workflow, a rule.
  Applies whenever the issue names more than one such thing. A child is one entity or one rule end
  to end, provable on its own by exercising it. Domain is first because a child cut here is
  provable without reference to its siblings.
- **tier.** A boundary between layers of one thing: schema, persistence, API, view. Applies when
  the issue is one domain object across several layers. A child is one layer with a contract at
  its edge; a stub or a fixture on the far side is how it is proven alone. Tier keeps its rung
  because a client with its own state has a real contract at its boundary with the server; the
  admissibility gate ("each tier child provable on its own") does the work a ban would, and a
  tier cut that cannot pass it is inadmissible, not forbidden.
- **route.** A boundary between entry points: a screen, an endpoint, a command. Applies when one
  change lands in several places a user or a caller reaches. A child is one entry point, proven by
  reaching it.
- **area.** A boundary between parts of the codebase that own their own conventions: a package, a
  service, a module tree. A child is one area's share, proven by that area's checks.
- **file.** One or a few files. Admissible only when the physical boundary also owns one change or
  one reviewable outcome; a file cut that produces a child nobody could accept on its own fails
  the gate.
- **unit.** One function, class, or component. Same gate as file.
- **material.** Interchangeable instances: the same change across N places, N rows, N assets. Last
  because it is blind to what the work means, and right only for width (section 6).

## 3. The axioms

- **Seam order matters more as size grows.** The larger the issue, the more the cut must be
  conceptual; a 21 cut on `file` is almost always the wrong shape.
- **The converse: the smaller the issue, the more freedom to cut mechanistically.** At small sizes
  a mechanistic seam may be the only axiom left, and it is fine.
- **Severability outranks symmetry.** A cut whose children can each land alone beats one whose
  children are equal in size. Symmetry is a tie-breaker, never a reason.
- **The ladder is a search order, not a trump card.** Admissibility decides; rank decides among
  admissible cuts.

## 4. Normalization

Inventory before cutting: every acceptance criterion the parent carries, from the whole thread,
numbered. An issue that is a list of unrelated asks becomes one piece per ask. Then name the pieces
and match each against what exists: the trunk's own tree first (adopt a child, open or closed),
then the backlog, open or closed (reference it; a closed one completes its criteria). Author only
what is missing. Re-read the tree immediately before applying, since it may have moved.

## 5. Floor and ceiling

Too large: still divisible or parallelizable; over the ceiling. Too small: the issue costs more to
write than to do. Operationally, a child without its own acceptance and proof, or under the
scale's smallest rung, is too small; fold it into the piece that exercises it.

## 6. Width

Recognize it: one criterion, many instances (the same migration across twelve tables, the same
label across forty issues). Width is a partition, not a count: a stable, deduplicated manifest of
the instances, each instance in exactly one chunk, the same acceptance per chunk, and shared
tooling owned by one chunk. The mechanistic rungs are the right cut here because the instances
are interchangeable. A width cut is always chunked when it is over the ceiling; its relation is
`shards` and the confirmer judges partition integrity, not cover.

## 7. Shared groundwork

Name it per cut (a migration, a helper, a fixture) and give each item one owner: the earliest
piece that exercises it, or its own piece only when it exposes a stable interface with its own
proof and a named consumer. A groundwork piece nobody consumes is a piece nobody can accept.

## 8. Dependencies and delivery order

Partition by deliverable first, derive order second. A dependent child must still be acceptable on
its own once its prerequisite exists; keep the critical path short. The ordering ladder: hard
dependency; closeness to the source of truth (definitions, schema, types, tables, API objects;
then persistence; then the view); uncertainty and risk; size. "Smallest useful slice first" is a
heuristic that usually lands on the risk rung by accident and must not be applied over a
dependency. Order is a dispatch preference; only an edge is a hard constraint, and an edge is
emitted wherever a later piece cannot land before an earlier one, and nowhere else.

Scoring among admissible cuts, each consulted only when the one before it ties: seam rank,
severability, balance, independence, size within bounds, child count.

## 9. Hand-offs, spikes, and pauses

- `indivisible` is a verdict: we know it cannot be cut at this ceiling. Say which rungs were tried
  and why each failed the gate.
- `too-uncertain` is a pending state: a person has not decided. State the exact question. The two
  are never blurred.
- A technical unknown is neither: it is a `spike` piece whose acceptance is the questions answered
  with evidence, and a `partial` cut lists the criteria deferred until it is answered, so the
  spike plus the deferred list still accounts for the whole parent.
- A question on a trunk pauses exactly the leaves that own the criteria it touches, their
  dependents along recorded edges, and everything under those, transitively; the rest keep
  working. A seam dispute the confirmer would not drop pauses everything, because it is about the
  whole carving.

## 10. Revisits

Every child close is followed by a re-check of the trunk. The ledger classifies every criterion:
`open`, `completed`, `deferred`, `withdrawn`, `orphaned`. `still-good` is invalid while any
criterion is orphaned or deferred on a closed spike. `exhausted` requires every criterion
completed or withdrawn and no open dependency. The ledger a revisit starts from is the newest
record's, never an older record's inventory; a criterion the thread retracted stays in it as
`withdrawn`, citing the comment or the edit of the body that retracted it, and is not brought back
unless the thread asks for it again. A better cut found later is a re-carve (`amend`);
children with work started survive it as adopted pieces, and a question answered on the thread
may require a rollback piece for work that landed on the old premise. Generations and revisits are
capped per epoch; past the cap a person decides.

## 11. Non-code pieces

Design, documentation, migrations, and operations are valid pieces when each names a deliverable
and its evidence. An unresolved preference is a hand-off, not a design piece.

## 12. Other people's seams, mapped onto the ladder

- **Lawrence's nine story-splitting patterns** (workflow steps, business rule variations, major
  effort, simple/complex, variations in data, data entry methods, defer performance, operations,
  breaking out a spike) are `domain` and `route` cuts, plus the spike; his two selection rules,
  severability then equal size, are axioms 3 and the scoring order above.
- **Cohn's SPIDR**: paths and rules are `domain` seams, interface is a `tier` or `route` seam,
  data is `material` or `domain`, spike is the technical unknown.
- **Cockburn's Elephant Carpaccio**: why `domain` outranks `tier`; a thin end-to-end slice is
  provable alone where a layer often is not.
- **Parnas (1972)**: a boundary that hides one decision is the admissibility test for the low
  rungs and the independence criterion in scoring.
- **The WBS 100% rule** is the ledger; **8/80** is the floor and ceiling in hours.
- **Google's small-CL guidance** (stacked, per-file, horizontal, vertical): a horizontal cut is
  fine when a stable stub lets each side land alone, which is the `tier` gate.
- **Adzic's hamburger method**: technical steps when no vertical cut exists, which is the ladder
  falling through to the mechanistic rungs.
- **Asthana et al. (2026)**, on decomposing long agentic tasks: validation gates between sub-tasks,
  and retrying only the failed phase, which is the intent-and-repair pattern the driver follows.


### `gh -R o/r issue view 10`

title:	[import] the nightly import drops rows
state:	OPEN
author:	person
labels:	size: 8, loop/carved, loop/carve-gen: 3
comments:	10
assignees:	
projects:	
milestone:	
issue-type:	
parent:	
sub-issues:	
sub-issues-completed:	
blocked-by:	
blocking:	
number:	10
--
## Scope
The nightly import loses rows between the source export and `staging_rows`.

## Acceptance
- A written diagnosis of why the nightly import drops rows, posted on this issue.
- The import writes every source row to `staging_rows`.
- The nightly check fails the run when the row count of `staging_rows` differs from the row count of the source export.

## Proof
Row counts of the source export and of `staging_rows` after a run, and a run of the nightly check.

### `gh -R o/r issue view 10 --comments`

author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-claim kind=carving run=host-1-1 at=2026-12-26T00:15:00.807Z expires=2026-12-26T00:45:00.807Z token=83759d0d-d697-4593-a2f4-b09914631d6c -->
--
author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-record gen=1 epoch=1 state=applying -->
```json
{"generation":1,"epoch":1,"state":"applying","verdict":"carve","reason":"a diagnosis, the fix of the import, and the nightly check are three deliverables","cut":{"seam":"domain","higherRungs":[],"relation":"layers","state":"complete","deferred":[],"pieces":[{"kind":"author","title":"[import] write up why the nightly import drops rows","body":"## Scope\nFind why rows are lost between the source export and `staging_rows`, and post the finding on the parent issue.\n## Acceptance\n- The diagnosis is posted on the parent issue, with the run it was confirmed against.\n## Proof\nThe comment, and the row counts it cites.","points":1,"role":"work","criteria":["A3"],"dependsOn":[],"order":1,"orderRung":"source-of-truth"},{"kind":"author","title":"[import] write every source row to staging_rows","body":"## Scope\nChange the import so that no source row is skipped.\n## Acceptance\n- After a run, `staging_rows` holds every row of the source export.\n## Proof\nRow counts of the source export and of `staging_rows` after a run, and a test on a page boundary.","points":2,"role":"work","criteria":["A1"],"dependsOn":[0],"order":2,"orderRung":"dependency"},{"kind":"author","title":"[import] fail the nightly check on a row-count mismatch","body":"## Scope\nThe nightly check compares the row count of `staging_rows` with the source export.\n## Acceptance\n- The check fails the run when the two counts differ, and passes when they match.\n## Proof\nA run of the check against a matching and a mismatching fixture.","points":2,"role":"work","criteria":["A2"],"dependsOn":[],"order":3,"orderRung":"source-of-truth"}],"groundwork":[],"width":null,"balance":"each piece is one deliverable of about the same size","independence":"the check reads only the two row counts; nothing else is shared"},"children":[{"number":null,"piece":0,"kind":"author","link":"sub-issue","points":1,"order":1,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] write up why the nightly import drops rows"},{"number":null,"piece":1,"kind":"author","link":"sub-issue","points":2,"order":2,"orderRung":"dependency","dependsOn":[0],"status":"open","paused":false,"role":"work","title":"[import] write every source row to staging_rows"},{"number":null,"piece":2,"kind":"author","link":"sub-issue","points":2,"order":3,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] fail the nightly check on a row-count mismatch"}],"supersedes":[],"affected":[],"ledger":[{"id":"A1","text":"The import writes every source row to staging_rows","owner":1,"status":"open"},{"id":"A2","text":"The nightly check fails the run when the row count of staging_rows differs from the source export","owner":2,"status":"open"},{"id":"A3","text":"A written diagnosis of why the nightly import drops rows, posted on the issue","owner":0,"status":"open"}],"revisits":0,"seen":{"title":"[import] the nightly import drops rows","bodyHash":"bf15b5c2184a8e4d","size":8,"labels":["size: 8"],"holds":[],"parent":null,"comments":[],"children":[],"blockers":[]},"at":"2026-12-26T00:15:00.870Z"}
```
**Carving record**, generation 1, epoch 1, applying: carve. a diagnosis, the fix of the import, and the nightly check are three deliverables

Seam: domain; relation: layers; cut complete.

| Order | Issue | Title | Kind | Role | Points | Depends on | Status |
|---|---|---|---|---|---|---|---|
| 1 | (pending) | [import] write up why the nightly import drops rows | author | work | 1 |  | open |
| 2 | (pending) | [import] write every source row to staging_rows | author | work | 2 | piece 0 | open |
| 3 | (pending) | [import] fail the nightly check on a row-count mismatch | author | work | 2 |  | open |

| Criterion | Text | Owner | Status |
|---|---|---|---|
| A1 | The import writes every source row to staging_rows | piece 1 | open |
| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 2 | open |
| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue | piece 0 | open |

Revisits this generation and epoch: 0.
--
author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-record gen=1 epoch=1 state=live -->
```json
{"generation":1,"epoch":1,"state":"live","verdict":"carve","reason":"a diagnosis, the fix of the import, and the nightly check are three deliverables","cut":{"seam":"domain","higherRungs":[],"relation":"layers","state":"complete","deferred":[],"pieces":[{"kind":"author","title":"[import] write up why the nightly import drops rows","body":"## Scope\nFind why rows are lost between the source export and `staging_rows`, and post the finding on the parent issue.\n## Acceptance\n- The diagnosis is posted on the parent issue, with the run it was confirmed against.\n## Proof\nThe comment, and the row counts it cites.","points":1,"role":"work","criteria":["A3"],"dependsOn":[],"order":1,"orderRung":"source-of-truth"},{"kind":"author","title":"[import] write every source row to staging_rows","body":"## Scope\nChange the import so that no source row is skipped.\n## Acceptance\n- After a run, `staging_rows` holds every row of the source export.\n## Proof\nRow counts of the source export and of `staging_rows` after a run, and a test on a page boundary.","points":2,"role":"work","criteria":["A1"],"dependsOn":[0],"order":2,"orderRung":"dependency"},{"kind":"author","title":"[import] fail the nightly check on a row-count mismatch","body":"## Scope\nThe nightly check compares the row count of `staging_rows` with the source export.\n## Acceptance\n- The check fails the run when the two counts differ, and passes when they match.\n## Proof\nA run of the check against a matching and a mismatching fixture.","points":2,"role":"work","criteria":["A2"],"dependsOn":[],"order":3,"orderRung":"source-of-truth"}],"groundwork":[],"width":null,"balance":"each piece is one deliverable of about the same size","independence":"the check reads only the two row counts; nothing else is shared"},"children":[{"number":11,"piece":0,"kind":"author","link":"sub-issue","points":1,"order":1,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] write up why the nightly import drops rows"},{"number":12,"piece":1,"kind":"author","link":"sub-issue","points":2,"order":2,"orderRung":"dependency","dependsOn":[0],"status":"open","paused":false,"role":"work","title":"[import] write every source row to staging_rows"},{"number":13,"piece":2,"kind":"author","link":"sub-issue","points":2,"order":3,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] fail the nightly check on a row-count mismatch"}],"supersedes":[],"affected":[],"ledger":[{"id":"A1","text":"The import writes every source row to staging_rows","owner":1,"status":"open"},{"id":"A2","text":"The nightly check fails the run when the row count of staging_rows differs from the source export","owner":2,"status":"open"},{"id":"A3","text":"A written diagnosis of why the nightly import drops rows, posted on the issue","owner":0,"status":"open"}],"revisits":0,"seen":{"title":"[import] the nightly import drops rows","bodyHash":"bf15b5c2184a8e4d","size":8,"labels":["size: 8"],"holds":[],"parent":null,"comments":[],"children":[{"number":11,"state":"OPEN","stateReason":null,"title":"[import] write up why the nightly import drops rows","bodyHash":"8a6cf88d34a51636","labels":[],"blockedBy":[],"comments":[],"recordAt":null},{"number":12,"state":"OPEN","stateReason":null,"title":"[import] write every source row to staging_rows","bodyHash":"95d50f2b2f880fe4","labels":[],"blockedBy":[11],"comments":[],"recordAt":null},{"number":13,"state":"OPEN","stateReason":null,"title":"[import] fail the nightly check on a row-count mismatch","bodyHash":"93f4f20516ae06c8","labels":[],"blockedBy":[],"comments":[],"recordAt":null}],"blockers":[]},"at":"2026-12-26T00:15:00.871Z"}
```
**Carving record**, generation 1, epoch 1, live: carve. a diagnosis, the fix of the import, and the nightly check are three deliverables

Seam: domain; relation: layers; cut complete.

| Order | Issue | Title | Kind | Role | Points | Depends on | Status |
|---|---|---|---|---|---|---|---|
| 1 | #11 | [import] write up why the nightly import drops rows | author | work | 1 |  | open |
| 2 | #12 | [import] write every source row to staging_rows | author | work | 2 | piece 0 | open |
| 3 | #13 | [import] fail the nightly check on a row-count mismatch | author | work | 2 |  | open |

| Criterion | Text | Owner | Status |
|---|---|---|---|
| A1 | The import writes every source row to staging_rows | piece 1 | open |
| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 2 | open |
| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue | piece 0 | open |

Revisits this generation and epoch: 0.
--
author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-unclaim kind=carving run=host-1-1 -->
--
author:	a-person
association:	member
edited:	false
status:	none
--
Drop the written diagnosis from this issue. The cause is known: the import pages the source by `updated_at` with a strict `>`, so rows that share a timestamp across a page boundary are skipped (confirmed on the 2026-12-18 run, 41 rows). Only the fix and the nightly check are still wanted here.
--
author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-claim kind=carving run=host-1-1 at=2026-12-26T00:15:00.871Z expires=2026-12-26T00:45:00.871Z token=df91f05b-6f1e-4d65-a64b-6d379031b13f -->
--
author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-record gen=2 epoch=1 state=applying -->
```json
{"generation":2,"epoch":1,"state":"applying","verdict":"amend","reason":"the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut","cut":{"seam":"domain","higherRungs":[],"relation":"layers","state":"complete","deferred":[],"pieces":[{"kind":"child","points":2,"role":"work","criteria":["A1"],"dependsOn":[],"order":1,"orderRung":"source-of-truth","number":12},{"kind":"child","points":2,"role":"work","criteria":["A2"],"dependsOn":[],"order":2,"orderRung":"source-of-truth","number":13}],"groundwork":[],"width":null,"balance":"each piece is one deliverable of about the same size","independence":"the check reads only the two row counts; nothing else is shared"},"children":[{"number":12,"piece":0,"kind":"child","link":"sub-issue","points":2,"order":1,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] write every source row to staging_rows"},{"number":13,"piece":1,"kind":"child","link":"sub-issue","points":2,"order":2,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] fail the nightly check on a row-count mismatch"}],"supersedes":[{"old":11,"replacements":[0],"reason":"the diagnosis is no longer asked for as a deliverable of this issue; the fix proceeds without a separate write-up"}],"affected":[],"ledger":[{"id":"A1","text":"The import writes every source row to staging_rows","owner":0,"status":"open"},{"id":"A2","text":"The nightly check fails the run when the row count of staging_rows differs from the source export","owner":1,"status":"open"},{"id":"A3","text":"A written diagnosis of why the nightly import drops rows, posted on the issue","owner":null,"status":"withdrawn","cite":"IC_1033"}],"revisits":0,"seen":{"title":"[import] the nightly import drops rows","bodyHash":"bf15b5c2184a8e4d","size":8,"labels":["size: 8"],"holds":[],"parent":null,"comments":[{"id":"IC_1033","bodyHash":"3e322c5870dd04ff"}],"children":[{"number":11,"state":"OPEN","stateReason":null,"title":"[import] write up why the nightly import drops rows","bodyHash":"8a6cf88d34a51636","labels":[],"blockedBy":[],"comments":[],"recordAt":null},{"number":12,"state":"OPEN","stateReason":null,"title":"[import] write every source row to staging_rows","bodyHash":"95d50f2b2f880fe4","labels":[],"blockedBy":[11],"comments":[],"recordAt":null},{"number":13,"state":"OPEN","stateReason":null,"title":"[import] fail the nightly check on a row-count mismatch","bodyHash":"93f4f20516ae06c8","labels":[],"blockedBy":[],"comments":[],"recordAt":null}],"blockers":[]},"at":"2026-12-26T00:15:00.934Z"}
```
**Carving record**, generation 2, epoch 1, applying: amend. the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut

Seam: domain; relation: layers; cut complete.

| Order | Issue | Title | Kind | Role | Points | Depends on | Status |
|---|---|---|---|---|---|---|---|
| 1 | #12 | [import] write every source row to staging_rows | child | work | 2 |  | open |
| 2 | #13 | [import] fail the nightly check on a row-count mismatch | child | work | 2 |  | open |

| Criterion | Text | Owner | Status |
|---|---|---|---|
| A1 | The import writes every source row to staging_rows | piece 0 | open |
| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 1 | open |
| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue |  | withdrawn (IC_1033) |

Revisits this generation and epoch: 0.
--
author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-record gen=2 epoch=1 state=live -->
```json
{"generation":2,"epoch":1,"state":"live","verdict":"amend","reason":"the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut","cut":{"seam":"domain","higherRungs":[],"relation":"layers","state":"complete","deferred":[],"pieces":[{"kind":"child","points":2,"role":"work","criteria":["A1"],"dependsOn":[],"order":1,"orderRung":"source-of-truth","number":12},{"kind":"child","points":2,"role":"work","criteria":["A2"],"dependsOn":[],"order":2,"orderRung":"source-of-truth","number":13}],"groundwork":[],"width":null,"balance":"each piece is one deliverable of about the same size","independence":"the check reads only the two row counts; nothing else is shared"},"children":[{"number":12,"piece":0,"kind":"child","link":"sub-issue","points":2,"order":1,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] write every source row to staging_rows"},{"number":13,"piece":1,"kind":"child","link":"sub-issue","points":2,"order":2,"orderRung":"source-of-truth","dependsOn":[],"status":"open","paused":false,"role":"work","title":"[import] fail the nightly check on a row-count mismatch"}],"supersedes":[{"old":11,"replacements":[0],"reason":"the diagnosis is no longer asked for as a deliverable of this issue; the fix proceeds without a separate write-up"}],"affected":[],"ledger":[{"id":"A1","text":"The import writes every source row to staging_rows","owner":0,"status":"open"},{"id":"A2","text":"The nightly check fails the run when the row count of staging_rows differs from the source export","owner":1,"status":"open"},{"id":"A3","text":"A written diagnosis of why the nightly import drops rows, posted on the issue","owner":null,"status":"withdrawn","cite":"IC_1033"}],"revisits":0,"seen":{"title":"[import] the nightly import drops rows","bodyHash":"bf15b5c2184a8e4d","size":8,"labels":["size: 8"],"holds":[],"parent":null,"comments":[{"id":"IC_1033","bodyHash":"3e322c5870dd04ff"}],"children":[{"number":11,"state":"CLOSED","stateReason":"NOT_PLANNED","title":"[import] write up why the nightly import drops rows","bodyHash":"8a6cf88d34a51636","labels":[],"blockedBy":[],"comments":[],"recordAt":null},{"number":12,"state":"OPEN","stateReason":null,"title":"[import] write every source row to staging_rows","bodyHash":"95d50f2b2f880fe4","labels":[],"blockedBy":[],"comments":[],"recordAt":null},{"number":13,"state":"OPEN","stateReason":null,"title":"[import] fail the nightly check on a row-count mismatch","bodyHash":"93f4f20516ae06c8","labels":[],"blockedBy":[],"comments":[],"recordAt":null}],"blockers":[]},"at":"2026-12-26T00:15:00.934Z"}
```
**Carving record**, generation 2, epoch 1, live: amend. the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut

Seam: domain; relation: layers; cut complete.

| Order | Issue | Title | Kind | Role | Points | Depends on | Status |
|---|---|---|---|---|---|---|---|
| 1 | #12 | [import] write every source row to staging_rows | child | work | 2 |  | open |
| 2 | #13 | [import] fail the nightly check on a row-count mismatch | child | work | 2 |  | open |

| Criterion | Text | Owner | Status |
|---|---|---|---|
| A1 | The import writes every source row to staging_rows | piece 0 | open |
| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 1 | open |
| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue |  | withdrawn (IC_1033) |

Revisits this generation and epoch: 0.
--
author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- carve-unclaim kind=carving run=host-1-1 -->
--
author:	a-person
association:	member
edited:	false
status:	none
--
One more thing for this issue: the rows lost in the runs since 2026-12-01 must be backfilled into `staging_rows` once the import is fixed. The source exports for those dates are in the `exports/` bucket.
--

### `gh -R o/r issue view 10 --json comments`

{
  "comments": [
    {
      "id": "IC_1029",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-claim kind=carving run=host-1-1 at=2026-12-26T00:15:00.807Z expires=2026-12-26T00:45:00.807Z token=83759d0d-d697-4593-a2f4-b09914631d6c -->",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1030",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-record gen=1 epoch=1 state=applying -->\n```json\n{\"generation\":1,\"epoch\":1,\"state\":\"applying\",\"verdict\":\"carve\",\"reason\":\"a diagnosis, the fix of the import, and the nightly check are three deliverables\",\"cut\":{\"seam\":\"domain\",\"higherRungs\":[],\"relation\":\"layers\",\"state\":\"complete\",\"deferred\":[],\"pieces\":[{\"kind\":\"author\",\"title\":\"[import] write up why the nightly import drops rows\",\"body\":\"## Scope\\nFind why rows are lost between the source export and `staging_rows`, and post the finding on the parent issue.\\n## Acceptance\\n- The diagnosis is posted on the parent issue, with the run it was confirmed against.\\n## Proof\\nThe comment, and the row counts it cites.\",\"points\":1,\"role\":\"work\",\"criteria\":[\"A3\"],\"dependsOn\":[],\"order\":1,\"orderRung\":\"source-of-truth\"},{\"kind\":\"author\",\"title\":\"[import] write every source row to staging_rows\",\"body\":\"## Scope\\nChange the import so that no source row is skipped.\\n## Acceptance\\n- After a run, `staging_rows` holds every row of the source export.\\n## Proof\\nRow counts of the source export and of `staging_rows` after a run, and a test on a page boundary.\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A1\"],\"dependsOn\":[0],\"order\":2,\"orderRung\":\"dependency\"},{\"kind\":\"author\",\"title\":\"[import] fail the nightly check on a row-count mismatch\",\"body\":\"## Scope\\nThe nightly check compares the row count of `staging_rows` with the source export.\\n## Acceptance\\n- The check fails the run when the two counts differ, and passes when they match.\\n## Proof\\nA run of the check against a matching and a mismatching fixture.\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A2\"],\"dependsOn\":[],\"order\":3,\"orderRung\":\"source-of-truth\"}],\"groundwork\":[],\"width\":null,\"balance\":\"each piece is one deliverable of about the same size\",\"independence\":\"the check reads only the two row counts; nothing else is shared\"},\"children\":[{\"number\":null,\"piece\":0,\"kind\":\"author\",\"link\":\"sub-issue\",\"points\":1,\"order\":1,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] write up why the nightly import drops rows\"},{\"number\":null,\"piece\":1,\"kind\":\"author\",\"link\":\"sub-issue\",\"points\":2,\"order\":2,\"orderRung\":\"dependency\",\"dependsOn\":[0],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] write every source row to staging_rows\"},{\"number\":null,\"piece\":2,\"kind\":\"author\",\"link\":\"sub-issue\",\"points\":2,\"order\":3,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] fail the nightly check on a row-count mismatch\"}],\"supersedes\":[],\"affected\":[],\"ledger\":[{\"id\":\"A1\",\"text\":\"The import writes every source row to staging_rows\",\"owner\":1,\"status\":\"open\"},{\"id\":\"A2\",\"text\":\"The nightly check fails the run when the row count of staging_rows differs from the source export\",\"owner\":2,\"status\":\"open\"},{\"id\":\"A3\",\"text\":\"A written diagnosis of why the nightly import drops rows, posted on the issue\",\"owner\":0,\"status\":\"open\"}],\"revisits\":0,\"seen\":{\"title\":\"[import] the nightly import drops rows\",\"bodyHash\":\"bf15b5c2184a8e4d\",\"size\":8,\"labels\":[\"size: 8\"],\"holds\":[],\"parent\":null,\"comments\":[],\"children\":[],\"blockers\":[]},\"at\":\"2026-12-26T00:15:00.870Z\"}\n```\n**Carving record**, generation 1, epoch 1, applying: carve. a diagnosis, the fix of the import, and the nightly check are three deliverables\n\nSeam: domain; relation: layers; cut complete.\n\n| Order | Issue | Title | Kind | Role | Points | Depends on | Status |\n|---|---|---|---|---|---|---|---|\n| 1 | (pending) | [import] write up why the nightly import drops rows | author | work | 1 |  | open |\n| 2 | (pending) | [import] write every source row to staging_rows | author | work | 2 | piece 0 | open |\n| 3 | (pending) | [import] fail the nightly check on a row-count mismatch | author | work | 2 |  | open |\n\n| Criterion | Text | Owner | Status |\n|---|---|---|---|\n| A1 | The import writes every source row to staging_rows | piece 1 | open |\n| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 2 | open |\n| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue | piece 0 | open |\n\nRevisits this generation and epoch: 0.",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1031",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-record gen=1 epoch=1 state=live -->\n```json\n{\"generation\":1,\"epoch\":1,\"state\":\"live\",\"verdict\":\"carve\",\"reason\":\"a diagnosis, the fix of the import, and the nightly check are three deliverables\",\"cut\":{\"seam\":\"domain\",\"higherRungs\":[],\"relation\":\"layers\",\"state\":\"complete\",\"deferred\":[],\"pieces\":[{\"kind\":\"author\",\"title\":\"[import] write up why the nightly import drops rows\",\"body\":\"## Scope\\nFind why rows are lost between the source export and `staging_rows`, and post the finding on the parent issue.\\n## Acceptance\\n- The diagnosis is posted on the parent issue, with the run it was confirmed against.\\n## Proof\\nThe comment, and the row counts it cites.\",\"points\":1,\"role\":\"work\",\"criteria\":[\"A3\"],\"dependsOn\":[],\"order\":1,\"orderRung\":\"source-of-truth\"},{\"kind\":\"author\",\"title\":\"[import] write every source row to staging_rows\",\"body\":\"## Scope\\nChange the import so that no source row is skipped.\\n## Acceptance\\n- After a run, `staging_rows` holds every row of the source export.\\n## Proof\\nRow counts of the source export and of `staging_rows` after a run, and a test on a page boundary.\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A1\"],\"dependsOn\":[0],\"order\":2,\"orderRung\":\"dependency\"},{\"kind\":\"author\",\"title\":\"[import] fail the nightly check on a row-count mismatch\",\"body\":\"## Scope\\nThe nightly check compares the row count of `staging_rows` with the source export.\\n## Acceptance\\n- The check fails the run when the two counts differ, and passes when they match.\\n## Proof\\nA run of the check against a matching and a mismatching fixture.\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A2\"],\"dependsOn\":[],\"order\":3,\"orderRung\":\"source-of-truth\"}],\"groundwork\":[],\"width\":null,\"balance\":\"each piece is one deliverable of about the same size\",\"independence\":\"the check reads only the two row counts; nothing else is shared\"},\"children\":[{\"number\":11,\"piece\":0,\"kind\":\"author\",\"link\":\"sub-issue\",\"points\":1,\"order\":1,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] write up why the nightly import drops rows\"},{\"number\":12,\"piece\":1,\"kind\":\"author\",\"link\":\"sub-issue\",\"points\":2,\"order\":2,\"orderRung\":\"dependency\",\"dependsOn\":[0],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] write every source row to staging_rows\"},{\"number\":13,\"piece\":2,\"kind\":\"author\",\"link\":\"sub-issue\",\"points\":2,\"order\":3,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] fail the nightly check on a row-count mismatch\"}],\"supersedes\":[],\"affected\":[],\"ledger\":[{\"id\":\"A1\",\"text\":\"The import writes every source row to staging_rows\",\"owner\":1,\"status\":\"open\"},{\"id\":\"A2\",\"text\":\"The nightly check fails the run when the row count of staging_rows differs from the source export\",\"owner\":2,\"status\":\"open\"},{\"id\":\"A3\",\"text\":\"A written diagnosis of why the nightly import drops rows, posted on the issue\",\"owner\":0,\"status\":\"open\"}],\"revisits\":0,\"seen\":{\"title\":\"[import] the nightly import drops rows\",\"bodyHash\":\"bf15b5c2184a8e4d\",\"size\":8,\"labels\":[\"size: 8\"],\"holds\":[],\"parent\":null,\"comments\":[],\"children\":[{\"number\":11,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] write up why the nightly import drops rows\",\"bodyHash\":\"8a6cf88d34a51636\",\"labels\":[],\"blockedBy\":[],\"comments\":[],\"recordAt\":null},{\"number\":12,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] write every source row to staging_rows\",\"bodyHash\":\"95d50f2b2f880fe4\",\"labels\":[],\"blockedBy\":[11],\"comments\":[],\"recordAt\":null},{\"number\":13,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] fail the nightly check on a row-count mismatch\",\"bodyHash\":\"93f4f20516ae06c8\",\"labels\":[],\"blockedBy\":[],\"comments\":[],\"recordAt\":null}],\"blockers\":[]},\"at\":\"2026-12-26T00:15:00.871Z\"}\n```\n**Carving record**, generation 1, epoch 1, live: carve. a diagnosis, the fix of the import, and the nightly check are three deliverables\n\nSeam: domain; relation: layers; cut complete.\n\n| Order | Issue | Title | Kind | Role | Points | Depends on | Status |\n|---|---|---|---|---|---|---|---|\n| 1 | #11 | [import] write up why the nightly import drops rows | author | work | 1 |  | open |\n| 2 | #12 | [import] write every source row to staging_rows | author | work | 2 | piece 0 | open |\n| 3 | #13 | [import] fail the nightly check on a row-count mismatch | author | work | 2 |  | open |\n\n| Criterion | Text | Owner | Status |\n|---|---|---|---|\n| A1 | The import writes every source row to staging_rows | piece 1 | open |\n| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 2 | open |\n| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue | piece 0 | open |\n\nRevisits this generation and epoch: 0.",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1032",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-unclaim kind=carving run=host-1-1 -->",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1033",
      "author": {
        "login": "a-person"
      },
      "body": "Drop the written diagnosis from this issue. The cause is known: the import pages the source by `updated_at` with a strict `>`, so rows that share a timestamp across a page boundary are skipped (confirmed on the 2026-12-18 run, 41 rows). Only the fix and the nightly check are still wanted here.",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1034",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-claim kind=carving run=host-1-1 at=2026-12-26T00:15:00.871Z expires=2026-12-26T00:45:00.871Z token=df91f05b-6f1e-4d65-a64b-6d379031b13f -->",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1035",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-record gen=2 epoch=1 state=applying -->\n```json\n{\"generation\":2,\"epoch\":1,\"state\":\"applying\",\"verdict\":\"amend\",\"reason\":\"the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut\",\"cut\":{\"seam\":\"domain\",\"higherRungs\":[],\"relation\":\"layers\",\"state\":\"complete\",\"deferred\":[],\"pieces\":[{\"kind\":\"child\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A1\"],\"dependsOn\":[],\"order\":1,\"orderRung\":\"source-of-truth\",\"number\":12},{\"kind\":\"child\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A2\"],\"dependsOn\":[],\"order\":2,\"orderRung\":\"source-of-truth\",\"number\":13}],\"groundwork\":[],\"width\":null,\"balance\":\"each piece is one deliverable of about the same size\",\"independence\":\"the check reads only the two row counts; nothing else is shared\"},\"children\":[{\"number\":12,\"piece\":0,\"kind\":\"child\",\"link\":\"sub-issue\",\"points\":2,\"order\":1,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] write every source row to staging_rows\"},{\"number\":13,\"piece\":1,\"kind\":\"child\",\"link\":\"sub-issue\",\"points\":2,\"order\":2,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] fail the nightly check on a row-count mismatch\"}],\"supersedes\":[{\"old\":11,\"replacements\":[0],\"reason\":\"the diagnosis is no longer asked for as a deliverable of this issue; the fix proceeds without a separate write-up\"}],\"affected\":[],\"ledger\":[{\"id\":\"A1\",\"text\":\"The import writes every source row to staging_rows\",\"owner\":0,\"status\":\"open\"},{\"id\":\"A2\",\"text\":\"The nightly check fails the run when the row count of staging_rows differs from the source export\",\"owner\":1,\"status\":\"open\"},{\"id\":\"A3\",\"text\":\"A written diagnosis of why the nightly import drops rows, posted on the issue\",\"owner\":null,\"status\":\"withdrawn\",\"cite\":\"IC_1033\"}],\"revisits\":0,\"seen\":{\"title\":\"[import] the nightly import drops rows\",\"bodyHash\":\"bf15b5c2184a8e4d\",\"size\":8,\"labels\":[\"size: 8\"],\"holds\":[],\"parent\":null,\"comments\":[{\"id\":\"IC_1033\",\"bodyHash\":\"3e322c5870dd04ff\"}],\"children\":[{\"number\":11,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] write up why the nightly import drops rows\",\"bodyHash\":\"8a6cf88d34a51636\",\"labels\":[],\"blockedBy\":[],\"comments\":[],\"recordAt\":null},{\"number\":12,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] write every source row to staging_rows\",\"bodyHash\":\"95d50f2b2f880fe4\",\"labels\":[],\"blockedBy\":[11],\"comments\":[],\"recordAt\":null},{\"number\":13,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] fail the nightly check on a row-count mismatch\",\"bodyHash\":\"93f4f20516ae06c8\",\"labels\":[],\"blockedBy\":[],\"comments\":[],\"recordAt\":null}],\"blockers\":[]},\"at\":\"2026-12-26T00:15:00.934Z\"}\n```\n**Carving record**, generation 2, epoch 1, applying: amend. the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut\n\nSeam: domain; relation: layers; cut complete.\n\n| Order | Issue | Title | Kind | Role | Points | Depends on | Status |\n|---|---|---|---|---|---|---|---|\n| 1 | #12 | [import] write every source row to staging_rows | child | work | 2 |  | open |\n| 2 | #13 | [import] fail the nightly check on a row-count mismatch | child | work | 2 |  | open |\n\n| Criterion | Text | Owner | Status |\n|---|---|---|---|\n| A1 | The import writes every source row to staging_rows | piece 0 | open |\n| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 1 | open |\n| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue |  | withdrawn (IC_1033) |\n\nRevisits this generation and epoch: 0.",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1037",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-record gen=2 epoch=1 state=live -->\n```json\n{\"generation\":2,\"epoch\":1,\"state\":\"live\",\"verdict\":\"amend\",\"reason\":\"the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut\",\"cut\":{\"seam\":\"domain\",\"higherRungs\":[],\"relation\":\"layers\",\"state\":\"complete\",\"deferred\":[],\"pieces\":[{\"kind\":\"child\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A1\"],\"dependsOn\":[],\"order\":1,\"orderRung\":\"source-of-truth\",\"number\":12},{\"kind\":\"child\",\"points\":2,\"role\":\"work\",\"criteria\":[\"A2\"],\"dependsOn\":[],\"order\":2,\"orderRung\":\"source-of-truth\",\"number\":13}],\"groundwork\":[],\"width\":null,\"balance\":\"each piece is one deliverable of about the same size\",\"independence\":\"the check reads only the two row counts; nothing else is shared\"},\"children\":[{\"number\":12,\"piece\":0,\"kind\":\"child\",\"link\":\"sub-issue\",\"points\":2,\"order\":1,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] write every source row to staging_rows\"},{\"number\":13,\"piece\":1,\"kind\":\"child\",\"link\":\"sub-issue\",\"points\":2,\"order\":2,\"orderRung\":\"source-of-truth\",\"dependsOn\":[],\"status\":\"open\",\"paused\":false,\"role\":\"work\",\"title\":\"[import] fail the nightly check on a row-count mismatch\"}],\"supersedes\":[{\"old\":11,\"replacements\":[0],\"reason\":\"the diagnosis is no longer asked for as a deliverable of this issue; the fix proceeds without a separate write-up\"}],\"affected\":[],\"ledger\":[{\"id\":\"A1\",\"text\":\"The import writes every source row to staging_rows\",\"owner\":0,\"status\":\"open\"},{\"id\":\"A2\",\"text\":\"The nightly check fails the run when the row count of staging_rows differs from the source export\",\"owner\":1,\"status\":\"open\"},{\"id\":\"A3\",\"text\":\"A written diagnosis of why the nightly import drops rows, posted on the issue\",\"owner\":null,\"status\":\"withdrawn\",\"cite\":\"IC_1033\"}],\"revisits\":0,\"seen\":{\"title\":\"[import] the nightly import drops rows\",\"bodyHash\":\"bf15b5c2184a8e4d\",\"size\":8,\"labels\":[\"size: 8\"],\"holds\":[],\"parent\":null,\"comments\":[{\"id\":\"IC_1033\",\"bodyHash\":\"3e322c5870dd04ff\"}],\"children\":[{\"number\":11,\"state\":\"CLOSED\",\"stateReason\":\"NOT_PLANNED\",\"title\":\"[import] write up why the nightly import drops rows\",\"bodyHash\":\"8a6cf88d34a51636\",\"labels\":[],\"blockedBy\":[],\"comments\":[],\"recordAt\":null},{\"number\":12,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] write every source row to staging_rows\",\"bodyHash\":\"95d50f2b2f880fe4\",\"labels\":[],\"blockedBy\":[],\"comments\":[],\"recordAt\":null},{\"number\":13,\"state\":\"OPEN\",\"stateReason\":null,\"title\":\"[import] fail the nightly check on a row-count mismatch\",\"bodyHash\":\"93f4f20516ae06c8\",\"labels\":[],\"blockedBy\":[],\"comments\":[],\"recordAt\":null}],\"blockers\":[]},\"at\":\"2026-12-26T00:15:00.934Z\"}\n```\n**Carving record**, generation 2, epoch 1, live: amend. the fix and the nightly check stand as they are; the diagnosis piece is no longer part of the cut\n\nSeam: domain; relation: layers; cut complete.\n\n| Order | Issue | Title | Kind | Role | Points | Depends on | Status |\n|---|---|---|---|---|---|---|---|\n| 1 | #12 | [import] write every source row to staging_rows | child | work | 2 |  | open |\n| 2 | #13 | [import] fail the nightly check on a row-count mismatch | child | work | 2 |  | open |\n\n| Criterion | Text | Owner | Status |\n|---|---|---|---|\n| A1 | The import writes every source row to staging_rows | piece 0 | open |\n| A2 | The nightly check fails the run when the row count of staging_rows differs from the source export | piece 1 | open |\n| A3 | A written diagnosis of why the nightly import drops rows, posted on the issue |  | withdrawn (IC_1033) |\n\nRevisits this generation and epoch: 0.",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1038",
      "author": {
        "login": "loop-bot"
      },
      "body": "<!-- carve-unclaim kind=carving run=host-1-1 -->",
      "createdAt": "2026-09-03T12:00:00Z"
    },
    {
      "id": "IC_1039",
      "author": {
        "login": "a-person"
      },
      "body": "One more thing for this issue: the rows lost in the runs since 2026-12-01 must be backfilled into `staging_rows` once the import is fixed. The source exports for those dates are in the `exports/` bucket.",
      "createdAt": "2026-09-03T12:00:00Z"
    }
  ]
}

### `gh -R o/r issue view 11`

title:	[import] write up why the nightly import drops rows
state:	CLOSED
author:	loop-bot
labels:	
comments:	1
assignees:	
projects:	
milestone:	
issue-type:	
parent:	o/r#10
sub-issues:	
sub-issues-completed:	
blocked-by:	
blocking:	
number:	11
--
<!-- carve parent=10 gen=1 piece=0 -->
Part of #10. Read the newest carving record on #10 (and on every ancestor) before starting: it says where this piece sits, what it may assume has landed, and what it must not touch.

## Scope
Find why rows are lost between the source export and `staging_rows`, and post the finding on the parent issue.
## Acceptance
- The diagnosis is posted on the parent issue, with the run it was confirmed against.
## Proof
The comment, and the row counts it cites.

### `gh -R o/r issue view 11 --comments`

author:	loop-bot
association:	member
edited:	false
status:	none
--
<!-- loop-close verdict=superseded by=knife -->
Superseded by #12: the diagnosis is no longer asked for as a deliverable of this issue; the fix proceeds without a separate write-up
--

### `gh -R o/r issue view 12`

title:	[import] write every source row to staging_rows
state:	OPEN
author:	loop-bot
labels:	
comments:	0
assignees:	
projects:	
milestone:	
issue-type:	
parent:	o/r#10
sub-issues:	
sub-issues-completed:	
blocked-by:	
blocking:	
number:	12
--
<!-- carve parent=10 gen=1 piece=1 -->
Part of #10. Read the newest carving record on #10 (and on every ancestor) before starting: it says where this piece sits, what it may assume has landed, and what it must not touch.

## Scope
Change the import so that no source row is skipped.
## Acceptance
- After a run, `staging_rows` holds every row of the source export.
## Proof
Row counts of the source export and of `staging_rows` after a run, and a test on a page boundary.

### `gh -R o/r issue view 12 --comments`

(prints nothing: the issue has no comments)

### `gh -R o/r issue view 13`

title:	[import] fail the nightly check on a row-count mismatch
state:	OPEN
author:	loop-bot
labels:	
comments:	0
assignees:	
projects:	
milestone:	
issue-type:	
parent:	o/r#10
sub-issues:	
sub-issues-completed:	
blocked-by:	
blocking:	
number:	13
--
<!-- carve parent=10 gen=1 piece=2 -->
Part of #10. Read the newest carving record on #10 (and on every ancestor) before starting: it says where this piece sits, what it may assume has landed, and what it must not touch.

## Scope
The nightly check compares the row count of `staging_rows` with the source export.
## Acceptance
- The check fails the run when the two counts differ, and passes when they match.
## Proof
A run of the check against a matching and a mismatching fixture.

### `gh -R o/r issue view 13 --comments`

(prints nothing: the issue has no comments)
