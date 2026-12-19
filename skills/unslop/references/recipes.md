# Unslop: Recipes

> Reference for the `unslop` skill. The commands a pass runs, run here on git 2.34.

## Find the gate

The first that exists: the command CI runs; where the repository is configured for
`burn-down-github-issues`, the `checkCommand` and `ciCommand` in its config; the check the
convention docs name; a manifest script or `Makefile` target that runs everything (`check`,
`verify`, `gate`); else every one of `lint`, `typecheck`, and `test` that exists, together. Where
the burndown sets both commands, run both. Record the exact command, and whether the repository
named it or it was assembled from parts.

A check that fails and then passes untouched is flaky: name it, and count it neither way. When the
gate is too slow to run per cut, run the zone's checks per cut and the full gate per cluster; when
it fails, undo that cluster's cuts newest first until it passes.

## Uncommitted pass

`scripts/snap.sh` writes the whole working tree (tracked, staged, and untracked; nothing ignored)
to a commit at `refs/unslop/<name>` and prints its SHA. It touches neither the index nor the
working tree, needs one existing commit, and does not use the stash.

```sh
sh <this-skill-dir>/scripts/snap.sh before          # once, before anything writes
sh <this-skill-dir>/scripts/snap.sh kept '<what>'   # then, and after every kept cut, pin, or fix
```

Each `kept` chains onto the last, so `git log refs/unslop/kept` is the ledger's spine, every row's
SHA stays reachable, and a fix can be read and undone apart from the cuts; an unchanged tree
returns the same SHA. The script refuses to replace a `before`: one already there belongs to an
earlier pass or another worktree, so report it and prefix this pass's names (`p2/before`,
`p2/kept`).

| Need | Command |
|---|---|
| Restore a refused cut | `git restore --source=refs/unslop/kept --worktree -- <paths it changed or deleted>`; then delete the files it created |
| See what the pass changed | `git diff --stat refs/unslop/before refs/unslop/kept` |
| Undo the whole pass | `git restore --source=refs/unslop/before --worktree -- :/`; then delete the files it created |
| Drop the snapshots | `git update-ref -d refs/unslop/<name>`, for each |

Name only paths the source holds: one path it does not know fails the whole restore. Compare
snapshot to snapshot: a diff against the working tree shows untracked files as deleted. The final
receipt is the SHA `snap.sh kept` prints straight after the last gate run. Leave the refs until
the change is committed; dropping `before` discards the only copy of any untracked file the pass
deleted.

## Committed pass

| Need | Command |
|---|---|
| Restore a refused cut | `git restore --staged --worktree -- <paths it changed or deleted>`; then delete the files it created |
| Commit a kept cut | `git add -- <its paths>`, then `git commit -m '<message>' -- <its paths>`, which leaves anything else that was staged out of the commit; never `git add -A`. Delete files with plain `rm`: that `git add` stages the deletion, and fails on a path `git rm` already removed |
| Undo a committed cut | `git revert <sha>` |
| See what the pass changed | `git diff --stat <start>..HEAD` |

Uncommitted changes outside the seed are someone's work in progress: leave them alone. A cut that
would have to touch such a file is `needs-decision`.

## Search

`git grep --untracked -n -F '<literal>' -- :/`. Without `--untracked` it skips untracked files,
where an uncommitted seed keeps its newest code; without `:/` it searches only below the current
directory. Either miss reads exactly like "no references".

## Observe

With no harness to watch through: a command that prints the behavior for inputs reaching every
branch the cut touches. Capture it at the baseline, break the code once to prove the capture can
fail, and compare after each cut. Keep the script untracked or outside the repository, and gone
before the final gate; the report says what it fed in and what it compared.

## Pin

A pin is a test of what the code does today, added before the cut in its own commit or snapshot,
asserting what a caller can see. If writing it shows that today's behavior is wrong, do not pin
it: that is a bug.

## The issue

Follow the tracker's template, title convention, and existing labels. Where nothing is
established: a title in the commit convention (`fix(scope): what is wrong`), and a body with
**Observed** (the exact output; a permalink at a pushed SHA, else the lines quoted), **Expected**
(and what says so), **Reproduction**, **Sites**, and **Done when** (numbered and checkable).
Describe the defect, never how it was found: no cleanup, no agent, no tool. One bounded outcome per
issue. On GitHub, `gh repo view --json viewerPermission,hasIssuesEnabled` answers whether the
session can write to the tracker; whose tracker it is remains a judgement.
