---
name: unslop
description: >-
  Cut slop out of code, tests, comments, docs, and config without changing behavior. Reads the
  repository's own standard first (its gate, lint config, convention docs, adopted patterns such
  as zone-composer, and neighboring code), maps the blast zone of its target as a graph, then
  makes one cut at a time, each kept only if the gate stays green and the code got smaller or
  closer to that standard. Bugs are never folded into a cut: they are clustered by cause, opened
  as issues, fixed in their own commits, and referenced. Use when asked to "unslop", "de-slop",
  "deslop", "run the slop cleaner", "clean up the slop", "remove the AI slop", "clean up", or
  "do a cleanup pass", on a diff, file, module, or branch; with no target it takes every
  uncommitted change. Skip unless asked, and for formatting alone, a bug hunt, or a redesign.
status: draft
---

# Unslop

> The least that still does the job.

Slop is what a repository carries that nothing depends on, that says less than its size, or that
breaks the repository's own rules. A pass removes it **without changing behavior**. A cut that
changes behavior is not a cut; it is an unreviewed change wearing a cleanup's name.

This feature is about a **blast zone**; its children are **cuts**. Every candidate ends with one
of six verdicts:

| Verdict | Means | Then |
|---|---|---|
| `cut` | gone, simpler, or conformed to a rule the repository wrote; the gate is green | kept |
| `reverted` | the gate went red, or it came out neither smaller nor conforming | restored exactly |
| `load-bearing` | evidence says something holds it up | left; the reason goes at the site |
| `unproven` | no proof reaches it | left; reported |
| `needs-decision` | it crosses the repository boundary, or turns on intent nobody ruled on | not made; the question is stated |
| `bug` | wrong, not extra: behavior a caller would call broken, or work presented as done that is not | never cut; see *Bugs* |

The pass runs in this order: seat, seed, standard, baseline gate, fixers, cuts, bugs, report. It
does not stop to ask: it picks the branch and the commits, the gate decides what stays, and what
it cannot settle gets a verdict. The user's constraints outrank this file. Asked for a review
only, it lists candidates with their likely verdicts and changes nothing.

## Seat

The session that wrote the code is its worst judge. If this session wrote it, or is carrying other
work, hand the pass to a fresh subagent or session with the seed, the user's constraints, and this
file, and nothing else; relay its report whole. Otherwise, or where no hand-off exists, make the
pass here, and say which in the report.

## Seed

| Pointed at | Seed |
|---|---|
| nothing | every uncommitted line: staged, unstaged, and untracked |
| paths, a directory, a symbol | those files as the working tree holds them, and their companions |
| a branch, a range, a pull request | the lines it changed against its base: the pull request's base, else the merge base with the default branch |

Candidates come from the seed. A cut goes wherever its edges reach, and what it orphans is a new
candidate wherever it lives. Slop noticed outside the seed is reported, not cut. A seed too big
for one sitting is split first: zones that share no edge can run in parallel worktrees.

One pass has one mode:

- **Uncommitted** (any seed file has uncommitted changes): snapshot before anything writes, cut
  in the working tree, commit nothing, and leave the index as found.
- **Committed** (the seed is clean): one commit per cut on a work branch, each one green; branch
  and commits are named for the change in the repository's convention, never for this pass. A cut
  is a `refactor`, `chore`, `docs`, `test`, or `style`, never a `fix` or a `feat`; a release tool
  believes the type. Push, or open a pull request, only when asked.

## Standard

The repository's standard outranks this skill's taste. Read all of it before naming a candidate;
an earlier row beats a later one.

| Layer | Where |
|---|---|
| Enforced | what CI and the check command run; the lint, formatter, and compiler config |
| Written | `AGENTS.md` and `CLAUDE.md` (nearest wins), `CONTRIBUTING.md`, and convention docs |
| Adopted | a pattern the docs name or the folders show, such as `zone-composer`; load its skill, and its rules govern the folders it shapes |
| Practiced | neighboring code outside the zone: the tenor to match where nothing is written |

- A rule the code breaks is a candidate. Conforming it is a cut even when nothing gets smaller;
  the ledger names the rule.
- Once the baseline is green, run the repository's own fixers (safe fixes only) over the seed, as
  the first cut; judge by eye only what is left. In a seed of lines, keep a fixer's output only
  where it lands on those lines.
- Every suppression is a candidate (a lint or type ignore, a skipped test, a per-file exclusion),
  and so is every warning the gate prints about the seed.
- Where written and practiced disagree, written wins and the disagreement is reported.

## Blast zone

Everything joined to a cut by an edge: what must be read before it, changed with it, and verified
after it. Walk it per cut. Outside it nothing changes; reformatting or renaming what is not being
cut is churn.

| Edge | Joins a node to | Found by |
|---|---|---|
| import | what it imports, and what imports it | the compiler, the language server, a search for its name, or a dead-code tool (not added to the repository) |
| companion | its tests, stories, styles, fixtures, snapshots, mocks, and platform twins | name and directory |
| mirror | what must agree with it and shares no import: a registry and its switch, a schema and its queries, a route and its links, an environment variable and its reader, a manifest dependency and its imports | searching for the literal |
| dynamic | what finds it by convention or by string: file-system routes, manifest entry points, reflection, handlers named in config, test IDs | knowing the framework; assumed present until ruled out |
| narrative | prose that describes it: a README, docs, comments elsewhere | searching for its names |
| boundary | consumers outside the repository: a published export, an endpoint, a stored value, a wire format, a flag | nothing; a cut that reaches it is `needs-decision` |

Never cut by hand: applied migrations, generated output, lockfiles, snapshots, vendored code,
license text, and changelogs. Change the source and regenerate, or leave them.

## Cut

Order: what nothing references, then what that orphaned, then simplifications. One cut is one
decision: a thing and whatever exists only for it (its comment, its test, its doc line), or one
kind of noise across the seed. For each:

1. **Is it load-bearing?** Look for a reason at the site, a test that names it, a dynamic
   consumer, and its provenance (`git log -S'<line>' -- <file>`): a line that arrived alone, in a
   fix, is a wall somebody hit; arriving with the feature proves nothing either way. Any one of
   these: its behavior stays, and the reason is copied to the site if none is there. Never
   invent one.
2. **Name it, if it is structural.** Before merging flags, modules, or layers, write in the
   ledger what it becomes, in the domain's nouns ("an upload is `idle`, `sending`, `failed`, or
   `done`"). What cannot be named is `unproven`.
3. **Cut across the whole zone in one change:** the parameter, every caller's argument, its test,
   its story, and its line in the docs.
4. **Run the gate.** Green, and smaller or conforming: keep it. Otherwise restore exactly, and
   record why.
5. **Pull the thread.** The imports, helpers, types, fixtures, keys, and dependencies the cut
   orphaned are next.

Stop when a full sweep keeps nothing.

- **Smaller means less to hold, net:** a state, a branch, a parameter, a name, a layer, a file, a
  dependency, a suppression, a sentence. Denser is not smaller; golf is refused.
- **No tombstones:** no comment about what was removed, no commented-out copy, no `_unused`
  rename, no shim for a caller that does not exist, no summary file.
- **Nothing added** except a test that pins behavior for a cut, a one-line reason on something
  load-bearing, what a rule being conformed to requires, and what a bug's fix needs.

Smells by family, and what makes each one load-bearing or a bug: `references/catalog.md`.

## Proof

The gate is what the repository decides with: CI's command, else the local check; lint, format,
types, and tests, not only the fast part.

- **Green before the first cut.** Whatever reddens the baseline goes first: as a cut when it is
  slop the gate flags, otherwise as a bug. If it cannot be made green, record the failing checks;
  any change in that set fails a cut.
- **A gate that cannot go red proves nothing.** Where tests may not reach a cut, break the code on
  purpose before cutting, watch the check that should catch it fail, and restore. Where it stays
  green, prove that part on another rung, or it is `unproven`.
- **Never bend the gate to a cut:** no new suppression, loosened rule, skipped test, or changed
  expectation; only a fix changes one. A test's call changes with a signature; what it asserts
  does not. A test leaves only with what it tested, or because it asserts nothing.
- **No gate:** cuts on the `search` rung only.

Each kept cut names the rung that proved it:

| Rung | Proven when | Fits |
|---|---|---|
| `search` | nothing references it on any edge | dead code, unused exports, orphaned files, stale docs |
| `types` | the compiler accepts the code without it, and rejects the case it guarded against | impossible-case guards, needless casts |
| `tests` | tests that run the changed lines and assert outcomes still pass | reshaped state and conditionals, merged duplicates |
| `observation` | the running thing, captured before and after, matches | interfaces, command output, anything untested |

Finding the gate, searching, the snapshot script, restoring one cut, and undoing a pass:
`references/recipes.md`.

## Bugs

A cut cannot fix a bug, and a fix buried in a cleanup is a change nobody reviewed. A cut that
would fix one in passing carries the wrong behavior through; the fix follows on its own.

1. Note it and keep cutting.
2. Cluster by root cause: one cluster, however many sites.
3. Open an issue per cluster when the bug is in committed code and the tracker is the user's own
   (theirs or their organization's, with write access; not a client's, not an upstream's). Search
   open and closed issues first; an existing one is referenced, not refiled. Otherwise draft the
   issue in the report. A vulnerability or a credential goes to the private channel, never a
   public issue.
4. Fix each cluster in its own commit, with a test that fails without the fix (a test that
   asserts the bug is rewritten into it), referencing the issue if one was filed (`Fixes #N`). It
   goes after the cuts around it, unless its test is the proof those cuts need.
5. Leave it open and unfixed when nothing written, tested, or practiced says what is right, or
   the fix is larger than the pass; the issue carries the question.

An uncommitted pass commits nothing: a bug in the uncommitted work is fixed in the working tree,
after its failing test, and needs no issue; a bug in committed code is filed and left for a commit
of its own. The issue's shape: `references/recipes.md`.

## Report

A ledger, not a story, in this order and no longer than it needs:

1. The result in one line: cuts kept, lines added and removed, and the final gate run
   (the exact command, the full SHA or snapshot, and the exit code).
2. What needs the user: every `needs-decision` and every open bug, each as one question.
3. The ledger: one row per candidate (what, where as found, verdict, rung, and commit or
   snapshot).
4. Bugs: clusters, issues filed or drafted, and fix commits.
5. Calls made without asking, and whether each can be undone.
6. What the standard lacked (no gate, no linter, a flaky check, a load-bearing line no test
   pins), slop seen outside the seed, and edges that could not be walked.
7. After an uncommitted pass: the snapshot refs, and paths whose staged copy is now stale.

The pass is done when every candidate has a verdict and the final gate run, by the baseline's
command, is green, or fails exactly as the baseline did. Otherwise it was an edit, not an unslop.

## Siblings

This skill lives in `simiancraft/simiancraft-skills` and uses its siblings instead of restating
them. None is required; a missing one narrows what the pass can prove.

| When the pass | It loads |
|---|---|
| reads or reshapes a React feature | `zone-composer`, where the repository adopted it: its rules and anti-pattern catalog name candidates, and its `references/refactoring.md` orders the cuts |
| must watch behavior it cannot test | `playwright-harness`, `playwright-storybook-flows`, `android-emulator-harness`, or `ios-simulator` |
| is about to call a label or test ID unused | `mobile-accessibility` |
| finds a plan file whose work shipped | `how-to-plan`; propose the deletion, never make it |
| has filed a bug it will not fix | say the issue is ready for `appraise-github-issues` and `fix-github-issue`; start neither |
| must split one zone, or spans sessions | `carve-github-issue`'s seams, and `how-to-plan` for the plan's shape; an open choice is `needs-decision`, not an interview |
| wants a second read on structure | the `review-software-architect` agent |
| lands as a pull request | `prove-work-on-github` |

A gap found in this skill or a sibling (a smell its catalog lacks, a recipe that no longer works):
finish the pass, then offer to open an issue on `simiancraft/simiancraft-skills`.

## The ceiling, named

Behavior is preserved only as far as the gate can see; what nothing observes can change unnoticed.
A missed dynamic or boundary edge reads exactly like "no references". A fresh seat removes the
author's memory, not a model's taste. Clustering by cause is an inference. This is a draft: the
git recipes and `scripts/snap.sh` were run on git 2.34; the issue path, the parallel split, and
the hand-off to the fix pipeline are written, not run.
