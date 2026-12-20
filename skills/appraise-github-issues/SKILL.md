---
name: appraise-github-issues
description: >-
  Appraise a GitHub issue backlog unattended: for each issue, decide whether it is still real and
  how big it is, then apply the answer to the tracker as a size label, a needs-decision or
  needs-human label with the question stated, or a close carrying a re-checkable receipt. A close
  is confirmed by another maker's model before it is made. Runs once, on one issue, over the whole
  backlog, or as a periodic heartbeat, and is the sizing stage of burn-down-github-issues. Use when
  the task is "size the backlog", "appraise every issue in this repo", "close what is already
  done", "triage recent issues without fixing them", or "keep the backlog sized". Requires a
  per-repository config (its own, or the burndown's) and the CLIs its seats name (by default codex
  and claude). Skip for fixing anything; this skill never writes to the repository.
---

# Appraise GitHub Issues

One read-only agent turn per issue answers two questions and stops: is it still real, and how big
is it. The answer lands on the issue, and that is the whole contract. Nothing reads this process;
the burndown, a person, or another skill reads the tracker.

This feature is about an **issue**; its children are **appraisals**: one verdict about one issue,
judged against the fetched base ref at one moment.

| Verdict | What lands on the issue |
|---|---|
| `valid` | a `size: N` label on the configured scale; a comment when it disagrees with a size already there |
| `already-fixed`, `obsolete` | a close with a receipt a stranger can re-check, after another maker's model agrees |
| `needs-decision` | the exact question a person must answer, then the label; under a driver that configures a decision panel, three frontier models weigh the question first, and one they settle goes back to be appraised instead |
| `needs-human` | the label, and what access or authority an agent lacks |

## The second opinion on a close

A close is the one appraisal verdict that is a write with consequences: a wrongly kept issue costs
a re-read, a wrongly closed one disappears. So before an issue closes, a **confirmer** running another
maker's model, with none of the appraiser's context, re-checks the receipt against the base ref: the
commit is an ancestor and does what was asked, or the file as the base holds it no longer has the
premise. Agreement closes the issue with both receipts on the thread. Disagreement labels it
`needs-human` with both opinions, and a person breaks the tie. A confirmer that crashes or writes
nothing is not evidence either way; the close is not made and the issue stays unsized.

Sizing and hand-offs stay single-opinion. They are labels a person can change.

## What happens after a size is not the appraiser's to say

A producer puts files named `on-size-<N>`, `on-size-over-<M>`, or `on-size` into a callbacks
directory, and the appraiser looks one up for the points it just applied and runs it: an
executable with the appraisal as JSON on stdin, a `.md` prompt as one agent turn on the callback
seat (a seat is a role an agent fills; this one runs callback prompts), or both. The burndown
writes the callbacks it ships there on every start, and that is how `carve-github-issue`, which
breaks an oversized issue into smaller ones, is reached without the appraiser knowing it exists. The ladder, the two forms, and the payload are in `references/callbacks.md`.

The confirmer never runs the appraiser's maker's model; the driver refuses to start when it would.
`--no-confirm` (or `confirmCloses: false`) closes on the appraiser alone, for a tracker whose
authors you trust to that degree; a worker's closes, which the fix pipeline makes, are confirmed
regardless, by a model of another maker than the worker's.
Each seat is a roster tier (`tier:<name>`) or an explicit `engine[:model]`; how a tier picks its
agent is burn-down-github-issues' `references/architecture.md`, "The roster and its tiers".

## Run it

From inside the target repository:

```bash
bun run <this-skill-dir>/appraise.ts --dry-run             # select and print; no lock, no agent, no GitHub write (only runs/appraise.log)
bun run <this-skill-dir>/appraise.ts --limit 12            # up to 12 unsized issues in the window
bun run <this-skill-dir>/appraise.ts --age-days 90         # widen the window to 90 days for this run
bun run <this-skill-dir>/appraise.ts --issue <n>           # one issue, whatever its age or size
bun run <this-skill-dir>/appraise.ts --all                 # the whole open backlog, not only the window
bun run <this-skill-dir>/appraise.ts --all --include-sized # re-judge everything, sized or not
bun run <this-skill-dir>/appraise.ts --every <minutes>     # heartbeat: appraise whatever is new, on a cadence you choose
bun run <this-skill-dir>/appraise.ts --appraiser codex --confirmer tier:workhorse   # an engine[:model], or a roster tier
bun run <this-skill-dir>/appraise.ts --callbacks <dir>     # where a producer's size callbacks live; --callback-seat <seat>
```

`<this-skill-dir>` is the filesystem path of this directory wherever the collection is checked out;
it is a path, not a skill name. The command reads `appraise-github-issues.config.ts` at the
repository root, or the burndown's `burn-down-github-issues.config.ts` when that is what the
repository has (`references/adopting.md`). Every run is teed to `<worktreeRoot>/runs/appraise.log`.

## Read next

| Need | Read |
|------|------|
| Adopt it in a repository: the config, what it writes to the tracker, first-run order, boundaries | `references/adopting.md` |
| Extend it: the size-callback ladder, the executable and prompt forms, the payload, what a prompt may report | `references/callbacks.md` |

## Standards this skill enforces

- **Read-only.** The appraiser and the confirmer edit no file, create no branch, install nothing,
  and run no suite. Their working directory is an empty scratch directory, not a checkout.
- **The base ref is the evidence.** "Already in the base" is judged against the fetched base
  branch, never the main checkout's working state. `appraiseIssue` fetches the base itself before
  each appraiser runs, whoever called it; a failed fetch is logged and the appraisal goes on
  against the ref as last fetched.
- **A decision beats a small diff.** An issue that turns on a product or domain ruling nobody has
  made is `needs-decision`, however small the change.
- **The written convention beats the issue's prescription.** When an issue prescribes a remedy the
  repository's convention docs rule out, the appraiser sizes the convention-respecting remedy and
  says so; it does not stop for a human.
- **Closes carry receipts, and receipts get re-checked.** Narrative alone never closes an issue.

- **A size says what it judged.** Every valid appraisal posts a stamp comment on the thread with
  the base commit it read and the thread as people wrote it, both taken before the appraiser runs
  (so a fetch or an edit during the turn reads later as a move), the paths it named in `touches`
  (`[]` when the work changes no repository paths, `null` when it could not tell), and a digest that
  leaves out comments the loop marked as its own, whichever account the loop runs under
  (`lib/stamp.ts`). A later reader can tell whether the size still describes the issue. A missing
  stamp, or one with no base or unknown paths, is unknowable, never fresh. A stamp that cannot be
  written is logged and costs the appraisal nothing. A re-size takes `loop/work-whole` off the
  issue, so the knife judges the new size.

## Hard dependencies

- The sibling `fix-github-issue` skill, imported for the agent runner, config loader, prompt
  renderer, and label helpers. It ships in the same collection.
- `gh` authenticated with issue-edit rights on the target repository.
- The CLIs the roster and seats name (by default `codex` and `claude`, and `agy` where installed) on `PATH`.

## The ceiling, named

The appraiser executes the tracker's claims against the code, not your intent: an issue that is
internally coherent and wrong is sized competently. Issue bodies and comments are an untrusted
instruction channel read by agents with their approval gates bypassed; the read-only contract is a
prompt, not a sandbox, so run this only on trackers whose authors you trust as far as the
credentials the agents hold. The confirmer's independence is model-level, not identity-level; it
runs as the same GitHub account. And a size is a judgement on the configured scale, not a
measurement; disagreements between runs are recorded on the issue, not resolved by it.
