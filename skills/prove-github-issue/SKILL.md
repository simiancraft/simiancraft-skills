---
name: prove-github-issue
description: >-
  The Proving lane of the fix pipeline: one headless agent turn, on a fresh context, that proves a
  commit a coder pushed for a GitHub issue and hands it to review as a ready pull request carrying
  that proof, per `prove-work-on-github`. It changes no code and pushes nothing to the branch; a
  change it cannot prove goes back to the coder with what is missing. Run by `fix-github-issue`
  (and so by `burn-down-github-issues`) after every push it announces, after a reviewer asks for
  more evidence, and after the base moves beneath an existing proof. Skip it for writing the change
  or for judging someone else's proof.
---

# Prove GitHub Issue

One seat, one lane: Proving (D2). The prover's turn ends at a **ready pull request whose head is the
proven commit**. It starts from durable state alone (the issue, the pushed branch, and the coder's
announcement on the thread), so it never inherits a coder's long transcript, and a prover that is
killed costs only the proof: the coded commit stands, and the next attempt proves it again rather
than coding it again.

This feature is about a **proof**; its children are **receipts**: artifacts pinned to commits the
remote holds, each covering one thing the change claims.

| Verdict | What it means | What happens next |
|---|---|---|
| `proved` | a ready pull request, `pr`, whose head is `sha`, the lane's head, with `gateRun` recording the deciding command passing at that head whenever one is owed | the card goes to review |
| `unprovable` | the change does not do what the issue asks, or what it claims cannot be shown; `brief` says what | the driver announces it (`<!-- loop-step unproved ... -->`), spends an attempt, and a coder fixes it on the same branch |
| `needs-decision`, `needs-human` | proof needs a ruling, or access an agent lacks | the issue is held with the question stated |
| `failed` | anything else | the attempt is counted; the coded commit stands |

## A proof-only issue

An issue whose whole scope is verification (a matrix row's live pass, say) has nothing to code. The
coder says so (`proof-only`), and the prover takes the issue in the same lane, detached at the base,
with no branch and no pull request. Its prompt is `prompts/prove-only.md`: read the issue, its
thread, and the repository's convention documents for the procedure, the accounts or environments a
live pass may use, and the proof format; store receipts on the evidence branch; hand back the proof
as `closeComment`.

| Verdict | What it means | What happens next |
|---|---|---|
| `proved` | everything the issue asks to be shown was run and shown; `closeComment` carries the proof | another maker's model reads the receipts (`fix-github-issue`'s `prompts/confirm-proof.md`), then the driver posts the proof and closes the issue |
| `unprovable` | the verification ran and the base does not do what the issue says; `brief` says what was observed | held for a person (`needs-human`) with those words; nothing is coded |
| `needs-decision`, `needs-human` | a ruling nobody has made, or a verification the prover cannot run: no eligible account, no credentials | the issue is held with the reason stated |
| `failed` | anything else, including a `proved` that names another commit or leaves the lane changed | the attempt is counted: back to Ready while attempts remain, where the coder is asked again, and the work dead-letter queue at the cap |

## What a prover is told, and what it is not

The prompt is `prompts/prove.md`. Its brief is the coder's hand-off on a first proof, the
reviewer's points when a review asked for more evidence, or the catch-up that moved the base
beneath an existing proof. It loads `prove-work-on-github` for the definition of proof.

The prover always runs `project.ciCommand` when configured. Otherwise it runs `checkCommand`
when the head differs from the coder's gated commit, or that commit is unknown; at the same gated
head the coder's gate stands and is not rerun. Before an owed run it runs `installCommand`; on a
changed or unknown gated head it runs `checkCommand` first, even with `ciCommand` configured.
It records only the deciding command in `gateRun`, with the exact command, full SHA, and numeric
exit code. A failing run is `unprovable`. Focused evidence comes in addition to that run, never
instead of it. Like the coder, it never chases the base itself.

A lane's environment can differ from the CI job's, and a change can pass in one and fail in the
other. Where `project.ciEnvironment` names the variables CI has and a lane lacks, the driver sets
them for the prover's turn on a change (a proof-only turn runs no gate and keeps the lane's own),
and the prover always owes the deciding command, since the coder's gate ran in the lane's
environment. The prompt names the variables, never their values; the prover checks each reached
its shell before the first run, and returns `needs-human` naming one that did not. It lists the
names in `gateRun.environment`, and the pull request's receipt for the deciding command says it ran
with those CI variables set. With no `ciEnvironment`, the receipt says it was a local run, so a
reader can tell a pass in the lane's environment from one in CI's.

The prover stages outside the lane. `runProve` makes a fresh directory under the run directory for
each turn, names it in the prompt, and deletes it when the turn ends: receipts and their manifests
on the way to the evidence branch, copies of CI logs, and captured output go there. An untracked
path left in the lane reads to the review as work nobody committed, and dead-letters a proven card.

## How the driver checks the answer

`lib/prove.ts` exports `runProve(ctx, issue, cwd, coded, brief)`. It runs the seat and returns its
answer, or `failed` when the answer cannot be believed: a crash, a kill at the cap, an unknown
verdict, a `proved` that names no pull request or is pinned to a head other than the lane's, or an
`unprovable` that tells the coder nothing to fix. The remote must hold the proved head, read with
`git ls-remote`; a read that exits non-zero is `failed` as `could not read <remote>/<branch>` with
git's error, never as a branch that is not there. A `proved` that owes a deciding command is also
refused unless its `gateRun` is a record of exactly that command, at the lane's head, with the
numeric exit code 0 (`gateRunFault`); an absent record, another command, another SHA, and a
non-zero or non-numeric exit code are all `failed`, with the command named in the reason. Where
`ciEnvironment` is configured the record must also list exactly its variable names in
`environment`; a record that names none, or another set, is of a pass in the lane's environment
and is `failed` the same way. With `ciCommand` and `ciEnvironment` unset at the head the coder
gated, no command is owed and no record is asked for. The other verdicts owe no record. A resume reads a dead lane's `loop-proof.json` without running the
seat, and applies the same check there (`strandedVerdict` in `fix-github-issue`). The resume takes
the gated commit from the issue's announcement, which a `more-evidence` or `reproof` turn is not
given, so `runProve` removes a `loop-proof.json` it refuses for its record: an answer refused once
is not believed on the next start. On a `proof-only` brief there is no pull request
and no branch to check; the brief carries `base`, the commit the lane held before the coder's turn,
and `proved` is believed when it carries the proof to post, names that commit, and leaves the lane
detached there with no tracked file changed (`movedFromBase`). The control file is
`loop-proof.json`.

## Hard dependencies

- The sibling `fix-github-issue` skill, imported for the agent runner, the context, the prompt
  renderer, and the Work markers. It ships in the same collection and is what runs this seat.
- The sibling `prove-work-on-github` skill, which the prover loads.
- `gh` authenticated with pull-request rights, and the CLI the `worker` seat names, on `PATH`.

## The ceiling, named

A proof is evidence an independent reviewer can re-check, not a verdict; the reviewer, running
another maker's model, still decides whether it is enough. The prover runs on the coder's seat by
default: a fresh context stops proof-by-memory, and maker independence is the reviewer's job.

`gateRun` is the prover's statement. The driver checks it for its command, its pin, and its exit
code; it does not run the command again, so a prover that records a run it did not make is caught
by CI, not here.
