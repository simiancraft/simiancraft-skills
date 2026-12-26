---
name: freshness-and-reproof
description: >-
  When existing proof has gone stale against the state of the repo and must be
  reacquired: the two-factor decay formula, partial reproof scoped by covered paths,
  asynchronous proof across comments, and the two distinct half-lives.
role: lifecycle-stage
stage: 5
---

# Freshness & Reproof

Proof is true as of the commit it was captured at. As the repo moves, some proof stays
valid and some goes stale. This stage decides which, and reacquires only what it must.

## Two distinct half-lives, kept separate

- **Validity decay** (this stage): repo-state-driven; proof goes stale and must be reacquired.
- **Storage lifetime** (`evidence-locker.md`): whether bytes are ever deleted. Current stance: never.

They coexist: superseded proof is replaced inline by fresh proof; the old bytes remain as
audit history. Stale does not mean deleted.

## The decay formula (two-factor)

Half-life is **not** primarily time; pure-time decay causes eternal reproving. It is a
function of repo state:

```
decay = f(distance from the release branch) * f(fraction of incoming change
          that intersects this artifact's covered paths)
```

- If a PR is far behind the release branch *and* the catch-up changes touched the paths an
  artifact covers, that artifact is stale; reacquire it.
- If CI is failing and the fix pulled files on your critical path, reacquire.
- Time is at most a backstop, not the primary signal.

## Partial reproof

Reacquire only proof whose covered paths the incoming change actually touched. A full-stack
operation where only the CSS changed does not need the backend transactions reproven, if the
manifest shows those covered paths were untouched. This is why each artifact records its
covered paths in `artifact-manifest.md`: "did the critical path change" becomes a set
intersection, not a guess.

## Asynchronous reproof shrinks the surface

Because proof is presented atomically across comments (`render.md`), a stale artifact can be
invalidated and reacquired on its own, leaving the rest of the proof standing. Smaller atomic
units mean a smaller reproof surface area.

## Computing the covered-paths intersection

Covered paths are the **import closure** of the files the change touches, not the touched files
themselves. A test receipt or a rendered frame depends on the whole module graph beneath the
component; a base change to a shared chassis module or a generated type invalidates the proof
while touching nothing the diff touched, and comparing filenames alone calls that fresh.

Catching up and reproving are separate decisions. A branch that is behind its base at all should
merge the base forward before proof is captured, before it is judged, and before it lands, because
the base is the truth until the work is merged; the intersection below never excuses a branch from
catching up. What it decides is whether the proof survives the catch-up or must be reacquired.

The working method, applied before every review and every merge by the `fix-github-issue` pipeline
in its whole-change form (see the honest limits below for what "whole-change" concedes):

1. **Incoming**: `git diff --name-only <captureSha>...<remote>/<base>`, the base's movement since
   capture. Empty means fresh, however long ago the capture was; time is a backstop, not a signal.
2. **Global invalidators short-circuit.** Some paths sit outside any import graph and everything
   depends on them: the lockfile, the package manifest, type and lint config, build config, the
   schema and its migrations, generated output, CI workflows. If the incoming set touches one,
   the proof is stale, full stop.
3. **Closure**: from the change's own files, follow `import`/`from`/`require` (including dynamic
   imports with literal specifiers) transitively, resolving the project's path aliases, until the
   graph is exhausted or outgrows a size cap. Past the cap, stop computing and call the proof stale;
   the conservative answer is the cheap one. Where a bundler resolves one specifier to a different
   file on each platform (`uri.web.ts` beside `uri.ts`), follow every variant: the proof exercised
   whichever one its platform resolved.
4. **Intersect** incoming against the closure. A non-empty intersection means reacquire; an empty
   one means the movement did not reach what this proof covers.
5. **Reverse consumers**: the closure runs outward from the change, so it never holds a file that
   imports the change. From each incoming source file, follow imports the same way; one that
   reaches a file the change touched is stale, since the base's consumer and the change's module
   have never been checked together. The base's movement has two ends, and each is walked as a
   tree of its own: the incoming files as they stood before the movement, then as they stand after
   it, with every import resolved against the files that end holds (a file the base added is
   there only after, one it deleted only before). A file that reaches the change in either tree
   is stale, so an import the base removed counts as much as one it added; the two trees are
   never joined, since an import one file lost and an import another gained make a path neither
   tree held. Count a module the change deleted or moved as touched, but only where the import
   would have reached it: a missing file the resolver tries before the one the import finds, not
   one it tries after (`./widget` finds `widget.ts` whether or not `widget/index.ts` is still
   there). Git stores a symbolic link as the destination it names, a text with no import in it,
   so follow a link to that destination within the same tree, whether it stands for a file or
   for a directory on the way to one; a link that ends at no file is no file. Read the
   destination one name at a time, as a file system does: a `..` climbs out of wherever the names
   before it led, so `bridge/../x` leaves the directory `bridge` is a link to, not the one
   `bridge` sits in. The file a link leads to is source where its own name has a source ending
   or the name the import used has one (`alias.ts`, a link to `template`). What a link led to
   still counts where it is the change's: an import through a link to a module the change deleted
   reaches the change, and so does an import of a path beneath one the change touched, such as a
   directory link it deleted or pointed elsewhere. Each walk has the
   same size cap: a walk that fills the cap exactly still answers, and one that outgrows it,
   meets a read that fails, meets a link that leaves the repository, or meets a link whose
   destination asks for a directory (a `..`, a `.`, a closing slash) where the tree's tracked
   files show none calls the proof stale.
   Release artifacts are not asked this question: the change does not read a file that reads it.

Honest limits: a static walk does not see string-built import paths, CSS and
asset coupling outside explicit imports, or coupling through a database. The reverse walk starts
only from incoming files whose names carry a source ending, so a link with no such ending that the
base points somewhere new (`current` to `releases/v2`) is not asked, and a file the base did not
change that imports through it is not named; nor is a file with no source ending that the base
edits, though a link with one names it. The global-invalidator
list is the blunt instrument covering what the walk cannot; a repository with heavy non-import
coupling should widen that list rather than trust the closure. And the intersection gates
freshness only; it never substitutes for CI on the merged result.

The burn-down gate runs the conservative whole-change variant: one closure computed from the
entire diff, and a stale answer reproves the whole pull request. The per-artifact refinement this
file's partial-reproof section describes, intersecting each artifact's own covered paths so only
the stale artifacts reacquire, is what the manifest's covered-paths field enables; it is designed,
not yet field-run.

There is no useful numeric threshold for "far behind." Distance matters only through the
intersection: a branch hundreds of commits back whose closure the base never entered is fresh,
and a branch one commit back whose shared chassis moved is stale.

## If pruning is ever forced

Should storage pressure ever force a rolling window, **prune by validity-staleness, not age**:
the best cull candidate is proof so far back it no longer reflects the current application.

## Consumes / produces

- Consumes: the manifest (covered paths, capture commit SHA), repo state (distance from release branch, CI).
- Produces: a reacquire list (which artifacts are stale), fed back into `acquire.md`.
