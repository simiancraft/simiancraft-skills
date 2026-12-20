---
name: judgement
description: >-
  The interpreter of the three aspects: judge whether the evidence is adequate for the
  change's physical scope, split adequacy from confidence, and map the score to an action
  (merge, gather more, or block).
role: rubric-interpreter
---

# Judgement

Proof exists to be judged. A merge-gating agent decides, from the proof on the thread,
whether the work can land. The presenting agent self-evaluates first, but the design target
is that a **second** agent, without the presenter's context, can evaluate the proof already
in the PR.

> Evaluating proof could stand on its own; it lives here for now because judging proof and
> producing it are tightly coupled.

## Two evaluation modes

- **Vision** for design and visual-fidelity claims: does the screenshot/flow actually look
  right against the spec.
- **Reasoning** for correctness claims: does the over-the-wire capture, DB shape, or log
  actually show the call was done correctly.

## What the evaluator needs

- The proof comment (`render.md`), read top to bottom.
- Each artifact's **manifest** entry (`artifact-manifest.md`): what it claims (scope tags),
  what it covers (paths), and the commit it was captured at.
- The ability to re-check: an immutable referent it can resolve, and an artifact whose content
  hash it can verify.

If the proof cannot be re-checked by someone without the presenter's context, the evaluator
should treat it as unproven and request reacquisition, not approve on trust.

## The adequacy scorecard

**Adequacy** answers one question: does the evidence cover what this change owes, at the depth its
physical size demands? The bar comes from `physical.md` (how much is owed) and `correctness.md`
(what must be proven); this scorecard is how the evaluator checks the evidence against that bar.

Score each **load-bearing claim** in the proof; a claim is load-bearing when the merge decision
would change if it were false. Every load-bearing claim must pass every row:

| Check | Pass condition |
|---|---|
| Receipted | The claim is paired with evidence, not narrative. "I ran it" with no output fails. |
| Pinned | The receipt cites an immutable referent: a full commit SHA, a content-addressed artifact, a hash-carrying permalink. A branch ref or "latest" fails. |
| Resolvable | Every cited referent resolves for a second reader: the SHA exists **on the remote**, not only in the author's local repository, and the artifact link opens. An amended or rebased commit leaves a SHA whose first nine characters still look right while nobody else can resolve it. |
| Fresh | Captured at the head under judgement. Proof captured before the last push gates an artifact that no longer exists; compare the SHAs, and consult `freshness-and-reproof.md` when the repo has moved since capture. |
| Re-checkable | A reader without the author's machine or context can re-run, re-open, or re-verify it. Evidence verifiable only by trusting the author fails, and so does a re-check command that reproduces only inside the author's environment (an override, a local path, a prepared checkout); the plain command is the receipt. |
| On point | What the receipt shows is what the claim says, across the claim's whole extent. A receipt can pass every row above and still contradict its own claim, or prove a narrower one: a run at one lane does not carry "the pool takes no further item" at the default concurrency, and a linear history does not carry "every merge". Read the receipt, not its presence. |
| Discriminating | The receipt would read differently if the claim were false. A test that still passes with the fix removed, or a fixture that cannot reach the failing configuration, receipts nothing. Where it is cheap, break the code and watch the receipt fail. |
| Faithful | What the comment quotes or summarizes matches the pinned artifact. An inline excerpt whose identifiers or counts differ from the linked file, or an abbreviation not marked as one, is narrative again; the artifact is the receipt, and the excerpt only points at it. |
| Clean | The receipt leaks no secret, token, or private detail. A leaking receipt fails adequacy outright, whatever else it proves. |

Two checks apply to the change as a whole rather than to any one claim:

- **The deciding command is covered.** Whatever else is captured, one receipt must exercise the
  command the pipeline itself uses to gate the change, not only a focused invocation the author
  chose. A proof can be sound, pinned, and reproducible and still miss the gate that determines
  the outcome; a merge gate can refuse on exactly this after reproducing every other
  receipt. Read the CI configuration to learn what runs, and expect proof of that.
- **Nothing load-bearing rests on narrative alone.** If any claim that would change the decision
  has no receipt, adequacy fails no matter how strong the rest is.

A decorative claim failing a row does not fail adequacy; note it and move on. Spending the
author's revision budget on ornament is its own kind of judgement error.

### Calibrating the load-bearing test

Apply the test by negating the claim: suppose it is false, and ask whether you would still return
the same action. How a claim is presented does not answer that; what it is attached to does.

Weight comes from:

- **The issue's acceptance text**, not the proof the issue suggested. A test built exactly as the
  issue proposed can still leave an acceptance sentence unreceipted.
- **Sentences the change itself adds** to a reference, a README, or a comment. A guarantee written
  into documentation is a claim under judgement, not prose beside the code.
- **Universals.** "Every", "all", "never", and "no further" are load-bearing over their whole
  extent; the one case that breaks them is usually the defect the issue describes.
- **Negative claims about code the change did not touch** ("nothing else reads this"). If false,
  the change breaks a caller it never mentions.

Weight does not come from the author's emphasis, the claim's position in the comment, or how much
evidence is attached to it. A live end-to-end run can look like the only real proof, and the claim
that one was made can still be decorative, when the issue is about decision points that a stubbed
run already exercises; leaving the run out is then a blind spot for the register, not a failed
row. A live run that was made and failed is different: it is a result, and it weighs as one.

`catalog.md` carries worked examples in both directions; add to it when a claim's weight surprises
you.

### Depth by physical size

The rows do not relax with size: a slight change with an unpinned receipt still fails Pinned. What
scales is **how many receipts each load-bearing claim owes**. Size the change yourself from the
diff, using the bands in `physical.md`, not from the author's description of it, then expect:

| Band | Each load-bearing claim owes |
|---|---|
| Slight | One receipt, and the diff may be it: where the claim is self-evident from the changed lines, no further capture is owed. |
| Ordinary | Two: the behaviour at the head, and a control showing the receipt can fail (the same check on the parent commit, or with the fix removed). The control satisfies Discriminating by evidence, not by the evaluator's inspection. |
| Heavy | The ordinary pair; plus one receipt for each boundary the claim's extent names (each exit of "every exit", the default configuration as well as the tested one, the second caller); plus, where a revert does not undo the change, the state before and after, and the undo path or a plain statement that there is none. |

Both change-level checks hold at every band; the deciding command is covered whatever the size.

Depth cuts both ways. Asking heavy depth of a slight change is the same error as chasing a
decorative claim. When your band differs from the one the author worked to, name the measure that
moved it ("one line, but a revert does not undo it"), so the work order explains its own size.

## Confidence

**Confidence** answers a different question: how sure is the merge decision, given anything the
evaluator could not cover? Adequacy scores the evidence presented; confidence scores the decision,
including what is absent.

Keep a register of blind spots: each thing that could not be re-checked, and why. Then weigh each
by what it sits under. A blind spot on a decorative detail costs little; a blind spot on whether a
mutation writes twice undercuts the decision regardless of how well everything else scored. An
honestly named blind spot (a check that would have required mutating shared state, hardware the
evaluator lacks, a paid external service) is worth more than a verdict bought by pretending the
check happened. Name the blind spot; never discount it.

### The register's shape

One entry per blind spot, four fields, so a second evaluator can audit the first's confidence
without redoing the review:

| Field | What it holds |
|---|---|
| Blind spot | The check that was not made, stated as the check ("a live landing was not exercised"), not as a feeling ("somewhat unsure about landing"). |
| Sits under | The claim it would have tested, and that claim's weight: load-bearing, decorative, or no claim the change makes. |
| Why uncoverable | What stopped the check for this evaluator: it would mutate shared state, it needs hardware or a paid service, the history cannot be replayed. |
| Still carried by | The receipt that carries the claim without this check, or "nothing". |

An entry undercuts the decision when it sits under a load-bearing claim and is carried by nothing.
Worked entries:

| Blind spot | Sits under | Why uncoverable | Still carried by |
|---|---|---|---|
| A live landing was not exercised | That landing hears a stop signal before it flips, notes, or parks (load-bearing) | It would change a real pull request | Signal tests at each decision point, with the writes to GitHub stubbed |
| Live account selection was not exercised | No claim the change makes; the routing under judgement does not depend on it | It would need a live account; the tests replay prepared responses | Not needed |
| The migration was not run against a production-sized table | That the backfill completes inside the lock timeout (load-bearing) | No copy of the data at that size is available to the evaluator | Nothing |

The first two are taken from field reviews and leave a merge standing. The third is constructed;
it does not, and tie-breaker 4 below decides whether it is gather-more or block.

Three rules keep the register honest:

- **It holds only what could not be checked.** A check the evaluator did not get to is unfinished
  evaluation, not a blind spot; go and make it.
- **An empty register is stated, not omitted.** "No blind spots" is a claim the second evaluator
  can test; silence is not.
- **The audit has three questions per entry:** is the claim's weight right (the load-bearing
  test), is the reason true (could the check have been made in another form), and does the
  carrying receipt pass the scorecard on its own.

## The action map

Return exactly one action:

| Action | When |
|---|---|
| **Merge** | Adequacy passes for every load-bearing claim, and no entry in the confidence register sits under a load-bearing claim that nothing else carries. |
| **Gather more** | The change looks right but the proof does not carry it: an adequacy row failed, the deciding command is uncovered, or a load-bearing claim rests on narrative. Name precisely what to acquire; the author cannot ask what you meant. |
| **Block** | The change itself is wrong, out of scope, or incomplete against what it claims to resolve, independent of how good the proof is. Name precisely what must change. |

Tie-breakers, in order:

1. **When adequacy and confidence disagree, follow confidence.** Complete-looking evidence with a
   load-bearing blind spot that nothing else carries is not a merge; approving proof you could
   not re-check is the failure this gate exists to prevent.
2. **Distinguish the change being short from the proof being short.** Block is about the work;
   gather-more is about the evidence. Sending a correct change back as blocked wastes a revision
   fixing nothing.
3. **A rejection is a work order, not a verdict on the author.** Write each item as the concrete
   thing to do, file and case named. Where review rounds are budgeted, reject on what actually
   stands between the change and merging, not on everything you would have done differently.
4. **An uncheckable load-bearing blind spot maps to gather-more when a checkable receipt could
   exist in another form**; ask for that form. Only when no receipt could exist for the claim does
   it become block, because a change whose correctness cannot be evidenced at all is not mergeable
   through this gate.
5. **An overreaching claim can be met by narrowing it.** When a receipt carries less than its
   claim says and the narrower claim still resolves the issue, the work order is to restate the
   claim, not to widen the proof. When the issue needs the full extent, the missing extent is owed
   as evidence (gather-more), or is a defect (block) once you have reproduced the failure there.
6. **Say which kind of work the rejection asks for.** There are three: change the code, capture a
   receipt, or edit the proof comment. A rejection that is only a comment edit (a leak, an
   unmarked abbreviation, an excerpt that drifted from its artifact, a re-check command dressed in
   the author's environment) says so in its first line, and states that no source change and no
   recapture is owed, so the author does not spend the revision redoing sound work. Under this map
   it is gather-more, since an adequacy row failed and the change is not wrong; a consumer whose
   own rules make a presentation defect a block keeps its label, and the first line still names
   the kind.

## Relationship to freshness

Before evaluating, confirm the proof is fresh (`freshness-and-reproof.md`); evaluating stale proof
gates the wrong artifact. Two freshness questions have two owners, and conflating them charges the
author for upstream churn: the **evaluator** confirms the proof was captured at the head under
judgement, while the **integration step** (whoever merges) answers whether the base has since
moved into the work's covered paths. Where a pipeline separates the roles, the evaluator does not
spend its verdict on base movement; the merger's answer is usually cheaper than a re-review, and a
gather-more issued for base movement asks the author to fix something that is not a defect in the
change.

## Consumes / produces

- Consumes: the proof comment, the manifest, current repo state.
- Produces: a merge verdict with reasons, and (if stale or insufficient) a reacquire request.

## Provenance

The scorecard rows and both change-level checks are shared with the merge gate of the
`burn-down-github-issues` skill, which applies them as its review rubric; the deciding-command
and remote-resolvable rows exist because each names a way a proof can look complete and still
fail the gate.

The on-point, discriminating, and faithful rows, the environment clause of the re-checkable row,
tie-breakers 5 and 6, and the register's fourth field come from that gate's reviews in the
`simiancraft/simiancraft-skills` repository, where each was a rejection, or a named blind spot,
that the earlier scorecard had no row for: pull requests #114, #119, #242, #245, #246, #247,
#249, #251, #254, #257, #260, and #261. The depth table is drafted from the same record: the
before-and-after controls the reviews reproduced on #247, #250, and #257, and the per-boundary
receipts they required on #249 and #251. Its bands are qualitative and have not been scored
against a labelled set of changes.
