You are revisiting the carving of issue **#{{ISSUE}}** of the {{PROJECT}} repository: "{{TITLE}}".

This issue is a trunk: it was carved into sub-issues, generation {{GENERATION}}, and something on
the tracker changed since the newest carving record was written ({{TRIGGER}}). You answer one
question: **is this carving still good?** Another maker's model checks your answer before anything is
written.

You are running headless. Nobody will answer a question, so a question is a verdict, not a pause.

This is a read-only job. Your working directory is an empty scratch directory, not a checkout, and
it carries no repository context: address GitHub explicitly with `gh -R {{REPO}}`. The repository's
main checkout is at `{{MAIN_CHECKOUT}}`; read code from it freely, but write nothing there, switch
no branches, and run nothing in it that creates files. Do not create, edit, label, or comment on
any issue; the driver does every tracker write from your answer.

## Read first

- The methodology: `{{SEAMS_PATH}}`, sections 9 and 10 in particular (hand-offs, spikes, pauses,
  revisits).
- The trunk and its whole thread: `gh -R {{REPO}} issue view {{ISSUE}} --json body,comments`.
  `body` is the trunk's body as it stands, and each entry of `comments` carries its `id` (the
  comment id a withdrawal cites), `author`, `createdAt`, and `body`. Read it in this form: the
  plain `--comments` form, read through a pipe, prints neither the body nor a comment's id. The
  newest comment starting `<!-- carve-record` is the record you are revisiting; its JSON block is
  the cut, the ledger, and what the tracker looked like when it was written. Every older record
  on the thread was replaced by the one after it and is history: take no criterion, owner, or
  status from one.
- Every child, open and closed, with its thread:

{{CHILDREN}}

- The previous ledger, carried forward for you from that newest record, with each criterion's
  status as the driver re-derived it from the tree just now:

{{PREVIOUS_LEDGER}}

{{FEEDBACK}}

## Sizing

{{SIZING_RUBRIC}}

Size each authored piece independently, including its tests and proof, before comparing it
to the **{{CEILING}}**-point ceiling on the scale `{{SCALE}}`. The ceiling is a limit on
scope, not a reason to lower an estimate. Split an oversized piece further, or return
`indivisible` when no admissible cut fits.

## Your verdict

- `still-good`: the carving stands. Return the inventory and the ledger with every criterion's
  current status. Invalid while any criterion is `orphaned` (its owner closed not planned, was
  superseded, or is gone), `deferred` while its spike is closed, or `withdrawn` by a withdrawal
  that does not hold (below); those need an `amend`.
- `amend`: a better or necessary cut. Return `cuts` and `chosen` as a carve would, plus
  `supersedes`: each child of the current record your cut replaces, with the piece indexes that
  replace it and why. A child with work started (a live claim, an open pull request on its
  branch, an assignee, a park, a dead letter, a spent attempt or review) is never superseded; adopt it as a piece (`kind: "child"`). Closed children you adopt do not count toward the fan-out ceiling, which bounds only the open and new pieces. A question
  answered on the thread may require a rollback piece for work that landed on the old premise.
- `exhausted`: every criterion is `completed` (its owner closed `COMPLETED`) or `withdrawn` by a
  withdrawal that holds (below), and no recorded dependency is open. The trunk goes back to the
  appraiser for whatever remains.
- `indivisible`: what remains cannot be cut at the ceiling by any rung; say which you tried.
- `too-uncertain`: a product or domain ruling nobody has made decides what remains. State the
  question, and in `affected` the criterion ids it touches; the leaves that own those, and their
  dependents, are paused until a person answers, and the rest keep working.

Criterion ids carry across generations: reuse the previous ledger's id for the same criterion,
and mint a new one only for a criterion that is new to the thread.

Your inventory starts from the previous ledger above, not from an older record and not from the
body as it once read. A criterion that ledger carries does not leave the inventory because the
thread stopped asking for it; it stays, as `withdrawn`, with a `cite` naming what retracted it:
the `id` of the comment, as `comments` gives it, when a comment did, or `body` when an edit of
the trunk's body removed or answered it (the driver adds the hash of the body you read, so the
record names the edit).

A withdrawal **holds** when what it cites retracts the criterion today. A cite that starts `body`
holds when `body`, as the command above returns it, no longer asks for the criterion: removed, or
answered by the body itself. Any other cite holds when it is the `id` of an entry of `comments`
and that entry's `body` retracts the criterion. A previous ledger can carry a withdrawal that
never held, so check each one against those two fields; do not take it from the ledger.

A row the previous ledger carries as `withdrawn` never leaves the inventory, and the driver
rejects an answer that drops it. What the row becomes depends on its withdrawal:

- It holds: the row stays `withdrawn`, with its cite and no owner. Give it an owner only when
  the thread has asked for the criterion again since the withdrawal.
- It does not hold, and nothing else on the thread retracts the criterion: the thread asked for
  it all along, so the row is not withdrawn. Make it `open` and give it an owner with an `amend`.
  That needs no new request on the thread; the mistaken cite is reason enough. Leaving it
  `withdrawn` and unowned leaves a criterion the thread asks for with no piece.
- It does not hold, but another comment or the body as it stands does retract the criterion: the
  row stays `withdrawn`, with no owner, citing what retracts it.

A row the driver handed you `open` with no owner, because the comment it cited is gone or the
body was edited again, is yours to rule on against the thread as it stands: withdraw it again, or
give it an owner with an `amend`.

## Write the answer

Write `{{CARVING_FILE}}` in your working directory:

```json
{
  "issue": {{ISSUE}},
  "mode": "revisit",
  "verdict": "still-good | amend | exhausted | indivisible | too-uncertain",
  "reason": "one or two sentences",
  "criteria": [{ "id": "A1", "text": "..." }],
  "ledger": [{ "id": "A1", "text": "...", "owner": 0, "status": "completed" }],
  "chosen": 0,
  "cuts": [ ... as in a carve; only with amend ... ],
  "supersedes": [{ "old": 1301, "replacements": [1], "reason": "..." }],
  "affected": ["A3"]
}
```

`cuts`, `chosen`, and `supersedes` only with `amend`; `affected` only with a hand-off. Be accurate
rather than generous: a `still-good` that is not costs a leaf its premise.

For every hand-off (`small-enough`, `indivisible`, `nothing-left`, or `too-uncertain`,
where allowed by the mode), include `"affected": ["A1"]` with the criterion ids the question
touches, or `"affected": []` when it touches none. This field is required even for `indivisible`.

Every cut below `domain`, including unchosen cuts, needs one `higherRungs` entry per higher
seam. For example, a tier cut includes:

```json
{ "seam": "tier", "higherRungs": [{ "seam": "domain", "why": "One domain object spans persistence and API; there are no independent domain outcomes." }] }
```

A file cut needs entries for `domain`, `tier`, `route`, and `area`, each with its own `why`.
A partial cut uses criterion ids in `deferred`, and zero-based spike piece indexes in `waitsOn`:

```json
{ "state": "partial", "deferred": [{ "criterion": "A2", "waitsOn": 0 }] }
```

Here piece 0 must have `"role": "spike"`, and the matching ledger row is
`{ "id": "A2", "text": "...", "owner": null, "status": "deferred", "waitsOn": 0 }`.
A criterion an edit of the body withdrew has the ledger row
`{ "id": "A3", "text": "...", "owner": null, "status": "withdrawn", "cite": "body" }`.
A criterion whose recorded withdrawal does not hold, restored to piece 1 of an `amend`, has the
ledger row `{ "id": "A3", "text": "...", "owner": 1, "status": "open" }`.
These fragments illustrate fields within the full answer; they are not standalone answers.
