#!/usr/bin/env bash
# What the revision from <reviewed> to <head> changed, read from the two commits with git alone
# (plus `bun build --no-bundle`, which prints a module without its comments, to compare the two
# commits' modules statement by statement). Touches no checkout: files are read with `git show`
# into a temporary directory that is removed at the end.
# v2, for the revision from 039958f to ad3ff98: the phrase list is that revision's, the phrases are
# looked for in every tracked file (not only under the skill), and part 5 compares the changed
# file line by line.
# usage (inside any clone that has both commits): revision-check-v2.sh <reviewed> <head>
set -u
A=$(git rev-parse "$1"); B=$(git rev-parse "$2"); D=skills/playwright-harness; F=$D/references/smoke-suite.md
T=$(mktemp -d); trap 'rm -r "$T"' EXIT
mkdir -p "$T/a" "$T/b"
echo "reviewed: $A"; echo "head:     $B"; echo "bun $(bun --version)"
echo; echo "== 1. extent =="
echo "commits from reviewed to head (first parent): $(git rev-list --first-parent --count "$A..$B"); parents of head: $(git rev-parse "$B^@" | tr '\n' ' ')"
echo "files changed (added, removed, path):"; git diff --numstat "$A" "$B" | sed 's/^/  /'
echo "changed paths outside $D/: $(git diff --name-only "$A" "$B" | grep -vc "^$D/")"
echo "tracked files at head: $(git ls-tree -r --name-only "$B" | wc -l); same path and blob as at reviewed: $(comm -12 <(git ls-tree -r "$A" | sort) <(git ls-tree -r "$B" | sort) | wc -l)"
echo "files under $D/ at head: $(git ls-tree -r --name-only "$B" -- $D | wc -l); same blob as at reviewed: $(comm -12 <(git ls-tree -r "$A" -- $D | sort) <(git ls-tree -r "$B" -- $D | sort) | wc -l)"
echo "tree of $D/smoke: $(git rev-parse "$A:$D/smoke") at reviewed, $(git rev-parse "$B:$D/smoke") at head"
echo "SKILL.md blob: $(git rev-parse --short "$A:$D/SKILL.md") at reviewed, $(git rev-parse --short "$B:$D/SKILL.md") at head"
echo; echo "== 2. the five WebGL script files, with comments removed (bun build --no-bundle) =="
for f in smoke/webgl-angle.case.mjs smoke/webgl.mjs smoke/webgl.test.ts smoke/webgl-default.case.mjs smoke/broken/webgl-software-as-hardware.case.mjs; do
  n=$(basename "$f")
  git show "$A:$D/$f" > "$T/a/$n"; git show "$B:$D/$f" > "$T/b/$n"
  ( cd "$T/a" && bun build --no-bundle "$n" 2>&1 ) > "$T/a/$n.out"; ( cd "$T/b" && bun build --no-bundle "$n" 2>&1 ) > "$T/b/$n.out"
  ha=$(sha256sum < "$T/a/$n.out" | cut -c1-16); hb=$(sha256sum < "$T/b/$n.out" | cut -c1-16)
  echo "$f: blob $(git rev-parse --short "$A:$D/$f") at reviewed, $(git rev-parse --short "$B:$D/$f") at head; $(wc -l < "$T/b/$n.out") lines without comments; sha256 $ha at reviewed, $hb at head: $( [ "$ha" = "$hb" ] && echo 'SAME statements' || echo 'DIFFERENT statements' )"
done
echo; echo "== 3. every changed line (git diff -U0), per file =="
for f in $(git diff --name-only "$A" "$B"); do echo "--- $f"; git diff -U0 "$A" "$B" -- "$f" | grep -E '^(@@|[-+][^-+])' | sed 's/^/  /'; done
echo; echo "== 4. where fixed phrases sit in every tracked file at each commit (presence only) =="
where() { # phrase
  for c in "$A" "$B"; do
    hits=$(git grep -n -F -e "$1" "$c" | sed -E -e "s#^[0-9a-f]+:##" -e 's/^([^:]+:[0-9]+):.*/\1/'  | tr '\n' ' ')
    echo "  $( [ "$c" = "$A" ] && echo 'reviewed' || echo 'head    ' ): ${hits:-none}"
  done
}
for p in 'a host that falls back to one would pass this case' 'falls back to one' 'would pass this case' 'such a string would pass the renderer check' 'renderer check' 'hardware check' 'a software renderer under some other name would not be caught'; do echo "\"$p\""; where "$p"; done
echo; echo "== 5. $F, line by line =="
git show "$A:$F" > "$T/a/doc"; git show "$B:$F" > "$T/b/doc"
echo "lines: $(wc -l < "$T/a/doc") at reviewed, $(wc -l < "$T/b/doc") at head"
echo "line numbers whose text differs: $(diff <(nl -ba "$T/a/doc") <(nl -ba "$T/b/doc") | grep '^>' | awk '{print $2}' | paste -sd' ')"
echo "lines 164 to 167 at reviewed:"; sed -n '164,167p' "$T/a/doc" | nl -v164 -ba | sed 's/^/  /'
echo "lines 157 to 167 at head:"; sed -n '157,167p' "$T/b/doc" | nl -v157 -ba | sed 's/^/  /'
echo "longest line among 157 to 167: $(sed -n '157,167p' "$T/a/doc" | awk '{ if (length($0) > m) m = length($0) } END { print m }') characters at reviewed, $(sed -n '157,167p' "$T/b/doc" | awk '{ if (length($0) > m) m = length($0) } END { print m }') at head"
