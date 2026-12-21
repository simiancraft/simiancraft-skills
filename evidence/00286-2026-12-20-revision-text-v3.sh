#!/usr/bin/env bash
# revision-text-v3.sh <base> <reviewed> <head>
#
# Read-only, from the root of a clone that has the three commits: what the revision
# <reviewed>..<head> changed in the files of the change <base>..<head>, and what the documentation,
# the code, and the test titles say at the reviewed commit and at the head. Everything is read with
# `git show`, `git diff`, and `git grep`; no file in the working tree is read.
set -u
export LC_ALL=C
[ $# -eq 3 ] || { echo "usage: revision-text-v3.sh <base> <reviewed> <head>" >&2; exit 2; }
B=$(git rev-parse "$1^{commit}"); R=$(git rev-parse "$2^{commit}"); H=$(git rev-parse "$3^{commit}")
DOC=skills/fix-github-issue/references/pipeline.md
SRC=skills/fix-github-issue/lib/pipeline.ts
TEST=skills/fix-github-issue/lib/pipeline.checks.test.ts
echo "base     $B"; echo "reviewed $R"; echo "head     $H"
echo "the head's parent is the reviewed commit: $([ "$(git rev-parse "$H^")" = "$R" ] && echo yes || echo no)"
echo "the base is a parent of the reviewed commit: $(git rev-list --parents -n 1 "$R" | grep -q "$B" && echo yes || echo no)"

echo; echo "== part 1: extent of the revision (git diff --numstat reviewed head)"
git diff --numstat "$R" "$H"
echo; echo "files of the whole change (base to head), and whether the revision touched each:"
for f in $(git diff --name-only "$B" "$H"); do
  if [ "$(git rev-parse "$R:$f")" = "$(git rev-parse "$H:$f")" ]; then echo "  same blob at reviewed and head   $f"; else echo "  CHANGED by the revision          $f"; fi
done

para() { git show "$1:$DOC" | awk '/^One wait ends sooner/ {on=1} on && /^$/ {exit} on {printf "%4d  %s\n", NR, $0}'; }
flat() { git show "$1:$DOC" | awk '/^One wait ends sooner/ {on=1} on && /^$/ {exit} on' | tr '\n' ' ' | sed -E 's/ +/ /g'; }
echo; echo "== part 2: the paragraph of $DOC that starts 'One wait ends sooner'"
echo "-- at the reviewed commit:"; para "$R"
echo "-- at the head:"; para "$H"

echo; echo "== part 3: sentences, searched in that paragraph with line breaks read as spaces (count at reviewed / count at head)"
while IFS= read -r phrase; do
  [ -n "$phrase" ] || continue
  printf '  %s / %s   %s\n' "$(flat "$R" | grep -o -F -- "$phrase" | wc -l)" "$(flat "$H" | grep -o -F -- "$phrase" | wc -l)" "$phrase"
done <<'PHRASES'
so it is a floor on how long the check has waited
so it is a floor on how long that run has waited, wherever the wait can tell one run from the next
A run that starts is forgotten, and counted afresh if it is queued again.
A rerun is counted afresh only where the wait can see that it is one
a rerun that keeps the name and the link (or, with no link, the place) is indistinguishable from the run it replaced and inherits that run's time
The wait knows a run from poll to poll by three things: its name; its details link, or its place among the checks of its name when it has no link; and its start time
which a GitHub Actions run already carries while it is still queued
(a start time `gh` prints as year 1, or one that is no date, counts as none)
A replacement that changes any of the three is counted from the poll that first shows it
and equally a rerun under the same link, or in the same place, with a start time of its own
when a name carries fewer checks than at the poll before, one has gone and the wait cannot say which, so every queued run of that name with no start time is counted afresh
One replacement is left that the wait cannot see: a run that takes the name, the link or place, and the start time (or the lack of one) of the run before it, with no fewer checks under the name.
for it the reported time is not a floor
and the landing can be refused that much early
Only a check run whose status is `queued` is judged this way
or `(<S> seconds)` when it sat less than a minute
PHRASES

echo; echo "== part 4: how a queued run is known, in $SRC"
for c in "$R" "$H"; do
  echo "-- at ${c:0:7}:"
  git show "$c:$SRC" | grep -n -E 'startedAt\?: string|let listed|const startOf|Date\.parse\(c\.startedAt\)|Number\.isFinite\(at\)|const count = new Map|count\.set\(nameOf|const started = startOf|const key = `|const lostOne|const since = |listed = count|queuedSince = seen' | sed 's/^/  /'
done

echo; echo "== part 5: the cases of $TEST"
titles() { git show "$1:$TEST" | grep -E "^  (it|test)\('" | sed -E "s/^  (it|test)\('//; s/', (async )?\(\) => \{\$//"; }
echo "cases whose title is on the line that opens them, at the reviewed commit: $(titles "$R" | wc -l); at the head: $(titles "$H" | wc -l)"
echo "-- titles at the reviewed commit that are not at the head:"; comm -23 <(titles "$R" | sort) <(titles "$H" | sort) | sed 's/^/  /'
echo "-- titles at the head that are not at the reviewed commit, with their line at the head:"
comm -13 <(titles "$R" | sort) <(titles "$H" | sort) | while IFS= read -r t; do echo "  $(git show "$H:$TEST" | grep -n -F -- "it('$t'" | cut -d: -f1)  $t"; done | sort -n

echo; echo "== part 6: every line under skills/ at the head that names startedAt, or gives the refusal's wording or its time form"
git grep -n -E 'startedAt|stuck in queued|\(<M> minutes\)|\(<S> seconds\)' "$H" -- skills | sed "s/^$H://" | cut -c1-170
