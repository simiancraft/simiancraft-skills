#!/usr/bin/env bash
# What the revision from <reviewed> to <head> changed, read from the two commits with git alone
# (plus `bun build --no-bundle`, which prints a module without its comments, to compare the two
# commits' modules statement by statement). Touches no checkout: files are read with `git show`
# into a temporary directory that is removed at the end.
# usage (inside any clone that has both commits): revision-check.sh <reviewed> <head>
set -u
A=$(git rev-parse "$1"); B=$(git rev-parse "$2"); D=skills/playwright-harness
T=$(mktemp -d); trap 'rm -r "$T"' EXIT
mkdir -p "$T/a" "$T/b"
echo "reviewed: $A"; echo "head:     $B"; echo "bun $(bun --version)"
echo; echo "== 1. extent =="
echo "commits from reviewed to head (first parent): $(git rev-list --first-parent --count "$A..$B"); parents of head: $(git rev-parse "$B^@" | tr '\n' ' ')"
echo "files changed (added, removed, path):"; git diff --numstat "$A" "$B" | sed 's/^/  /'
echo "changed paths outside $D/: $(git diff --name-only "$A" "$B" | grep -vc "^$D/")"
echo "files under $D/ at head: $(git ls-tree -r --name-only "$B" -- $D | wc -l); same blob as at reviewed: $(comm -12 <(git ls-tree -r "$A" -- $D | sort) <(git ls-tree -r "$B" -- $D | sort) | wc -l)"
echo "SKILL.md blob: $(git rev-parse --short "$A:$D/SKILL.md") at reviewed, $(git rev-parse --short "$B:$D/SKILL.md") at head"
echo; echo "== 2. the five WebGL script files, with comments removed (bun build --no-bundle) =="
for f in smoke/webgl-angle.case.mjs smoke/webgl.mjs smoke/webgl.test.ts smoke/webgl-default.case.mjs smoke/broken/webgl-software-as-hardware.case.mjs; do
  n=$(basename "$f")
  git show "$A:$D/$f" > "$T/a/$n"; git show "$B:$D/$f" > "$T/b/$n"
  ( cd "$T/a" && bun build --no-bundle "$n" 2>&1 ) > "$T/a/$n.out"; ( cd "$T/b" && bun build --no-bundle "$n" 2>&1 ) > "$T/b/$n.out"
  ha=$(sha256sum < "$T/a/$n.out" | cut -c1-16); hb=$(sha256sum < "$T/b/$n.out" | cut -c1-16)
  echo "$f: $(wc -l < "$T/b/$n.out") lines without comments; sha256 $ha at reviewed, $hb at head: $( [ "$ha" = "$hb" ] && echo 'SAME statements' || echo 'DIFFERENT statements' )"
  if [ "$ha" != "$hb" ]; then diff "$T/a/$n.out" "$T/b/$n.out" | grep -E '^[<>]' | sed -E 's/^</    reviewed:/; s/^>/    head:    /'; fi
done
echo; echo "== 3. every changed line (git diff -U0), per file =="
for f in $(git diff --name-only "$A" "$B"); do echo "--- $f"; git diff -U0 "$A" "$B" -- "$f" | grep -E '^(@@|[-+][^-+])' | sed 's/^/  /'; done
echo; echo "== 4. where fixed phrases sit under $D/ at each commit (presence only) =="
where() { # phrase
  for c in "$A" "$B"; do
    hits=$(git grep -n -F -e "$1" "$c" -- $D | sed -E -e "s#^[0-9a-f]+:$D/##" -e 's/^([^:]+:[0-9]+):.*/\1/'  | tr '\n' ' ')
    echo "  $( [ "$c" = "$A" ] && echo 'reviewed' || echo 'head    ' ): ${hits:-none}"
  done
}
for p in 'a software renderer cannot pass the hardware check' 'a renderer that holds a documented software marker cannot pass the hardware check' 'on any other host the' 'still a software one' 'depends on' 'before it reads a renderer string at all' 'would pass this case' 'does not always quote a renderer'; do echo "\"$p\""; where "$p"; done
echo "a line that says the browser falls back to a software renderer anywhere else (\"Anywhere else the browser falls back\"):"; where 'Anywhere else the browser falls back'
echo; echo "== 5. the text at head =="
echo "references/smoke-suite.md lines 157 to 167:"; git show "$B:$D/references/smoke-suite.md" | sed -n '157,167p' | nl -v157 -ba | sed 's/^/  /'
echo "smoke/webgl-angle.case.mjs lines 1 to 5:"; git show "$B:$D/smoke/webgl-angle.case.mjs" | sed -n '1,5p' | nl -ba | sed 's/^/  /'
echo "smoke/webgl.mjs, the refusal sentence:"; git show "$B:$D/smoke/webgl.mjs" | grep -n 'cannot pass the hardware check' | sed 's/^/  /'
echo "smoke/webgl.test.ts, the expected sentence:"; git show "$B:$D/smoke/webgl.test.ts" | grep -n 'cannot pass the hardware check' | sed 's/^/  /'
