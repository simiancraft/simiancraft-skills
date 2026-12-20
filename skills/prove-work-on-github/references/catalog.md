---
name: catalog
description: >-
  The living gallery of worked examples: great proof to imitate, fake proof to recognize,
  and claims whose weight is easy to misjudge. Expands over time; a shard candidate (later
  catalog/<tag>.md).
role: cross-cutting
---

# Catalog

A living body of work; it grows as we find better proof and new ways to fake it. Three parts:
proof to imitate, proof to distrust, and claims whose weight is easy to misjudge.

An entry marked **field** was met in a merge gate's review; the number names the pull request in
the `simiancraft/simiancraft-skills` repository, where the review can be read. An entry marked
**constructed** was not met as written: no proof under review made that claim. Where a constructed
entry is built from something a review did report, its source names the pull request and says what
was reported.

> This file is a **shard candidate.** When it grows, split into `catalog/<scope-tag>.md`.

## Great proof (to imitate)

> TODO: worked end-to-end examples per scope tag, each showing the claim, the artifacts, the
> immutable referent, and how a reader re-checks.

## Fake proof (to recognize)

The negative space of the axiom; "pics or it didn't happen" failure modes. Initial list, to expand:

- **The confabulated URL.** A PR or run link that was never observed, asserted from memory.
- **Localhost dressed as CI.** A screenshot of a local run presented as the pipeline's result.
- **"I ran the command."** Exit code 0 reported as "the remote advanced"; the push was never confirmed.
- **The green checkmark that proves nothing.** A workflow ran; that is not "the feature works."
- **Stale reuse.** An artifact from an earlier commit presented for code that has since changed.
- **The moving referent.** Proof pinned to a branch name or `blob/main/...` instead of a SHA.
- **The leaky receipt.** Real proof that also exposes a token or credential; a liability, not an asset.
- **The receipt that refutes its claim.** Pinned, fresh, and resolvable, and what it shows
  contradicts the sentence above it. Field: #245, #249, #261.
- **The proof of the easy case.** A universal claim receipted at the one configuration where it
  holds: a pool of one lane, a linear history, each half separately but never together. Field:
  #114, #251, #260.
- **The test that cannot fail.** A passing test that still passes with the fix removed, because
  another path produces the same observable result. Field: #119.
- **The drifted excerpt.** An inline quote whose identifiers differ from the linked artifact, or
  an abbreviation not marked as one. Field: #242, #246.
- **The inherited green.** "The gate passed" resting on a hand-off or an earlier record, not on a
  capture at this head. Field: #119, #120.
- **The re-check only the author can run.** A command wrapped in an environment override or a
  local path, where the plain command reproduces the result. Field: #247, #257.

> TODO: for each, a one-line "what proof would have been real here."

## Load-bearing or decorative (calibrating the test)

A claim is load-bearing when the merge decision would change if it were false (`judgement.md`).
The test is easy to state and easy to misapply, because presentation misleads in both directions.
For each entry: negate the claim, then ask whether the action changes.

### Looks decorative, is load-bearing

| The claim | Why it looks decorative | Negated | Source |
|---|---|---|---|
| A sentence the change adds to a reference document: "the pool takes no further item" after a stop signal. | It is prose beside the code, and the code has its own test. | At the default concurrency a sibling lane still took an item; the issue's acceptance sentence is unmet. The test used a pool of one lane. Block. | Field: #114 |
| The unstated half of "the focused tests pass": that those tests would fail if the guard they cover were removed. | Nobody writes it down. It rides inside the routine line every proof carries, and that line was true. | The tests do not detect the guard's removal: with the guard disabled, all 33 still passed, because another path gave the same observable result. They were the proof's only check for acceptance item A13 of the issue (a lane under another run's claim is not judged), so a pass cannot tell a working guard from a missing one. A13 is unproven, which is not the same as false; the reviewer's own temporary tests found the guard sound, and the proof on the thread still did not carry it. Gather more: a test that fails with the guard removed. | Field: #119 |
| An aside about code the change did not touch: that nothing reads the seats it leaves absent. | It reads as reassurance, not as a result. | Setup code did read them. If the aside is false, the change breaks a caller it never mentions; here the claim was narrowed to what the receipts showed. | Field: #254 |
| The word "every": every exit releases the lock; every covered merge triggers reproof. | It reads as emphasis on a claim already shown. | One exit kept the lock; one history shape skipped the reproof. That single case is the defect the issue describes. Block. | Field: #249, #251 |

### Looks load-bearing, is decorative

| The claim | Why it looks load-bearing | Negated | Source |
|---|---|---|---|
| "It was also exercised in a live run against the real service." | A live run feels like the only real proof, so a proof without one feels unfinished. | No live run was made. The issue asked about routing and named decision points, and runs with the responses prepared or the writes stubbed exercised each one, so the decision is the same; the omitted check goes in the confidence register as a blind spot. That holds for an omitted check only. A live run that was made and failed is a result, not a missing ornament: it is evidence against the change, and the decision changes. | Constructed, from blind spots reported on #252 and #257. Neither proof claimed a live run; each review named the live check it had not made, and merged. |
| Which platform variant of a file the bundler prefers. | The change is about platform variants, so their order looks central. | The change follows every configured variant, so whichever one wins, the same files are covered. | Field: #248 |
| The mechanism offered for a failure that has been reproduced. | The explanation reads as the heart of the finding. | The reproduction decides. A different mechanism with the same reproduction leaves the verdict where it was; mark the mechanism as inferred and move on. | Field: #114 |
| "And it is faster", on a correctness fix. | A number is attached, and numbers look like evidence. | The issue asked for correct output. A slower correct fix merges; a faster wrong one does not. | Constructed |

When the same claim would land in a different table on a different issue, the issue's acceptance
text decides, not the claim's wording.
