#!/usr/bin/env bash
# revision-text.sh <base> <reviewed> <head>
#
# Read-only, from the root of a clone that has the three commits: what the revision <reviewed>..<head>
# changed, and what the documentation and the tests say at each commit. Everything is read with
# `git show` and `git diff`; no file in the working tree is read.
set -u
[ $# -eq 3 ] || { echo "usage: revision-text.sh <base> <reviewed> <head>" >&2; exit 2; }
B=$(git rev-parse "$1^{commit}"); R=$(git rev-parse "$2^{commit}"); H=$(git rev-parse "$3^{commit}")
DOC=skills/fix-github-issue/references/pipeline.md
SRC=skills/fix-github-issue/lib/pipeline.ts
TEST=skills/fix-github-issue/lib/pipeline.checks.test.ts
echo "base     $B"; echo "reviewed $R"; echo "head     $H"
echo "the head's parent is the reviewed commit: $([ "$(git rev-parse "$H^")" = "$R" ] && echo yes || echo no)"
echo "the reviewed commit's parent is the base: $([ "$(git rev-parse "$R^")" = "$B" ] && echo yes || echo no)"

echo; echo "== part 1: extent of the revision (git diff --numstat reviewed head)"
git diff --numstat "$R" "$H"
echo; echo "files of the whole change (base to head), and whether the revision touched each:"
for f in $(git diff --name-only "$B" "$H"); do
  if [ "$(git rev-parse "$R:$f")" = "$(git rev-parse "$H:$f")" ]; then echo "  same blob at reviewed and head   $f"; else echo "  CHANGED by the revision          $f"; fi
done

para() { # para <commit>: the paragraph of DOC that starts "One wait ends sooner", with file line numbers
  git show "$1:$DOC" | awk '/^One wait ends sooner/ {on=1} on && /^$/ {exit} on {printf "%4d  %s\n", NR, $0}'
}
flat() { git show "$1:$DOC" | awk '/^One wait ends sooner/ {on=1} on && /^$/ {exit} on' | tr '\n' ' ' | sed -E 's/ +/ /g'; }
echo; echo "== part 2: the paragraph of $DOC that starts 'One wait ends sooner'"
echo "-- at the base: $(git show "$B:$DOC" | grep -c '^One wait ends sooner') such paragraph(s)"
echo "-- at the reviewed commit:"; para "$R"
echo "-- at the head:"; para "$H"

echo; echo "== part 3: sentences, searched in that paragraph with line breaks read as spaces (count at reviewed / count at head)"
while IFS= read -r phrase; do
  [ -n "$phrase" ] || continue
  printf '  %s / %s   %s\n' "$(flat "$R" | grep -o -F -- "$phrase" | wc -l)" "$(flat "$H" | grep -o -F -- "$phrase" | wc -l)" "$phrase"
done <<'PHRASES'
A run that starts, or is replaced by a rerun, is counted afresh.
A run that starts is forgotten, and counted afresh if it is queued again.
A rerun is counted afresh only where the wait can see that it is one
the wait knows a run by its name and its details link, or by its place among the checks of its name when it has no link
so a rerun under a new link starts a new count
a rerun that keeps the name and the link (or, with no link, the place) is indistinguishable from the run it replaced and inherits that run's time
<check> (<M> minutes)`
or `(<S> seconds)` when it sat less than a minute
so it is a floor on how long the check has waited
Only a check run whose status is `queued` is judged this way
PHRASES

echo; echo "== part 4: the comment at the key, and the time expression, in $SRC"
for c in "$R" "$H"; do
  echo "-- at ${c:0:7}:"
  git show "$c:$SRC" | grep -n -E 'A rerun that|keeps both cannot be told|keeps that run.s first sighting|Math\.floor\(|sat < 60_000|Whole minutes; whole seconds' | grep -n -E 'rerun|keeps|sat|since\) /|Whole' | sed 's/^[0-9]*:/  /'
done

echo; echo "== part 5: the cases of $TEST whose title names a rerun, a link, or seconds"
for c in "$R" "$H"; do
  echo "-- at ${c:0:7} ($(git show "$c:$TEST" | grep -c -E "^  (it|test)\(") cases in the file):"
  git show "$c:$TEST" | grep -n -E "^  it\('.*(rerun|link|seconds)" | sed 's/^/  /'
done
echo "-- the body of the renamed case is the same text at both commits:"
body() { git show "$1:$TEST" | awk -v t="$2" 'index($0, t) {on=1; next} on && /^  }\);/ {exit} on' | sha256sum | cut -c1-16; }
echo "  reviewed, 'counts a rerun from when it was queued, not from the run it replaced': $(body "$R" "counts a rerun from when it was queued, not from the run it replaced")"
echo "  head, 'counts a rerun whose details link changed from when it was queued, not from the run it replaced': $(body "$H" "counts a rerun whose details link changed from when it was queued, not from the run it replaced")"

echo; echo "== part 6: every line under skills/ at the head that gives the refusal's wording or its time form"
git grep -n -E 'stuck in queued|\(<M> minutes\)|\(<S> seconds\)' "$H" -- skills | sed "s/^$H://" | cut -c1-200
