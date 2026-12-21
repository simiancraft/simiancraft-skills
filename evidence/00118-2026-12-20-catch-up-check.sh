#!/usr/bin/env bash
# What a catch-up merge of main brought under the change, read from the commits with git.
# Run from any checkout that has the three commits:
#
#   bash catch-up-check.sh <old-base> <old-head> <new-head>
#
# <old-base> and <old-head> are the pair the earlier receipts were captured against; <new-head> is
# the old head with main merged in. Nothing is checked out or written.
set -u
OB=$(git rev-parse "$1^{commit}"); OH=$(git rev-parse "$2^{commit}"); NH=$(git rev-parse "$3^{commit}")
B=skills/burn-down-github-issues
R=skills/fix-github-issue/lib/resume.ts
checks=0; failed=0
ok() { checks=$((checks+1)); if [ "$1" = 0 ]; then echo "  ok    $2"; else failed=$((failed+1)); echo "  FAIL  $2"; fi; }
# fn <commit> <file> <name>: the text of a top-level function, from its declaration to the first line that is only "}"
fn() { git show "$1:$2" | awk -v n="$3" '$0 ~ "^(export )?(async )?function " n "[(]" {on=1} on {print} on && /^}$/ {exit}'; }
hash() { sha256sum | cut -c1-16; }

echo "old base: $OB"; echo "old head: $OH"; echo "new head: $NH"
echo
echo "1. The new head is a merge of main into the old head"
P1=$(git rev-parse "$NH^1"); P2=$(git rev-parse "$NH^2" 2>/dev/null || echo none)
echo "  first parent:  $P1"; echo "  second parent: $P2"
[ "$P1" = "$OH" ]; ok $? "the first parent is the old head"
git merge-base --is-ancestor "$OB" "$P2"; ok $? "the old base is an ancestor of the second parent, so the second parent is a later main"
NB=$P2
echo "  commits of main between the old base and the second parent (first parent):"
git log --first-parent --format='    %H %s' "$OB..$NB"

echo
echo "2. What the merge brought in (old head against new head)"
git diff --numstat "$OH" "$NH" | sed 's/^/    /'
IN=$(git diff --name-only "$OH" "$NH")
n=$(printf '%s\n' "$IN" | grep -c "^$B/")
[ "$n" = 0 ]; ok $? "no incoming file is under $B/ ($n are)"

echo
echo "3. The change's own files, old head against new head"
CH=$(git diff --name-only "$NB" "$NH")
echo "  files that differ between the second parent and the new head: $(printf '%s\n' "$CH" | wc -l)"
same=0; total=0
for f in $CH; do total=$((total+1)); a=$(git rev-parse "$OH:$f"); b=$(git rev-parse "$NH:$f"); if [ "$a" = "$b" ]; then same=$((same+1)); else echo "    DIFFERS $f"; fi; done
[ "$same" = "$total" ]; ok $? "$same of $total have the same blob at the old head and at the new head"
[ "$(git diff --name-only "$OB" "$OH")" = "$CH" ]; ok $? "the list is the list of files that differed between the old base and the old head"
a=$(git diff "$OB" "$OH" | git patch-id --stable | cut -d' ' -f1); b=$(git diff "$NB" "$NH" | git patch-id --stable | cut -d' ' -f1)
echo "  patch id, old base to old head:      $a"; echo "  patch id, second parent to new head: $b"
[ "$a" = "$b" ] && [ -n "$a" ]; ok $? "the two patch ids are equal: the change is the same set of hunks on either side of the merge"
overlap=$(comm -12 <(printf '%s\n' "$IN" | sort) <(printf '%s\n' "$CH" | sort) | wc -l)
[ "$overlap" = 0 ]; ok $? "no file is both incoming and changed by this pull request ($overlap are)"

echo
echo "4. Which of the change's files import an incoming file"
for f in $CH; do
  case "$f" in *.ts) ;; *) continue;; esac
  for i in $IN; do
    base=$(basename "$i")
    if git show "$NH:$f" | grep -qE "(from|import\\()? *['\"][./a-z-]*/$base['\"]"; then echo "    $f names $base"; fi
  done
done
echo "  names $B/loop.ts imports from $R at the new head:"
NAMES=$(git show "$NH:$B/loop.ts" | awk '/^import \{$/ {buf=""; on=1; next} on && /^\} from / { if ($0 ~ /lib\/resume\.ts/) print buf; on=0; next } on {gsub(/[ ,]/,""); buf=buf $0 " "}')
echo "    $NAMES"
[ "$(git show "$OH:$B/loop.ts" | sha256sum)" = "$(git show "$NH:$B/loop.ts" | sha256sum)" ]; ok $? "loop.ts is byte for byte the same at the old head and at the new head, so it imports the same names"

echo
echo "5. Each of those functions in $R, old head against new head"
for name in $NAMES; do
  a=$(fn "$OH" "$R" "$name" | hash); b=$(fn "$NH" "$R" "$name" | hash)
  la=$(fn "$OH" "$R" "$name" | wc -l); lb=$(fn "$NH" "$R" "$name" | wc -l)
  if [ "$a" = "$b" ]; then echo "    $name: same text ($lb lines, sha256 $b)"; else echo "    $name: CHANGED ($la lines, sha256 $a -> $lb lines, sha256 $b)"; fi
done
echo "  hunks of $R, by the function each sits in:"
git diff -U0 "$OH" "$NH" -- "$R" | grep '^@@' | sed -E 's/^@@ (-[0-9,]+ \+[0-9,]+) @@ ?(.*)$/    \1  \2/'

echo
echo "6. Where the change's dispatch bodies meet those functions at the new head"
RP=$(fn "$NH" "$B/loop.ts" resumePull)
start=$(git show "$NH:$B/loop.ts" | grep -n '^async function resumePull(' | cut -d: -f1)
echo "  resumePull starts at loop.ts line $start; lines below are counted from there"
hold=$(printf '%s\n' "$RP" | grep -n 'holdForDispatch(' | head -1 | cut -d: -f1)
echo "    line $hold: $(printf '%s\n' "$RP" | sed -n "${hold}p" | sed 's/^ *//')"
late=0
for name in $NAMES; do
  for ln in $(printf '%s\n' "$RP" | grep -n "\\b$name(" | cut -d: -f1); do
    echo "    line $ln: calls $name"
    [ "$ln" -gt "$hold" ] || late=1
  done
done
[ -n "$hold" ] && [ "$late" = 0 ]; ok $? "every call resumePull makes into $R comes after the line that asks the hold"
echo "  the Ready callback (the function handed to refillingPool in main):"
CB=$(git show "$NH:$B/loop.ts" | awk '/refillingPool\(/ {on=1} on {print} on && /^    \);$/ {exit}')
used=''
for name in $NAMES; do printf '%s\n' "$CB" | grep -q "\\b$name(" && used="$used $name"; done
echo "    lines: $(printf '%s\n' "$CB" | wc -l); calls into $R:${used:- none}"
printf '%s\n' "$CB" | grep -q 'holdForDispatch('; ok $? "the Ready callback asks the hold"
end=$((start + $(printf '%s\n' "$RP" | wc -l) - 1))
echo "  every call from loop.ts to a function that changed (resumePull is lines $start to $end):"
for name in $NAMES; do
  a=$(fn "$OH" "$R" "$name" | hash); b=$(fn "$NH" "$R" "$name" | hash)
  [ "$a" = "$b" ] && continue
  git show "$NH:$B/loop.ts" | grep -n "\\b$name(" | sed "s/^/    loop.ts:/" | cut -c1-110
done

echo
echo "7. What the change's documents say about the seam the incoming change is in"
git show "$NH:$B/references/operating.md" | grep -n -i 'stranded' | grep -i 'finish\|refuse' | cut -c1-400 | sed 's/^/    operating.md:/'
[ "$(git rev-parse "$OH:$B/references/operating.md")" = "$(git rev-parse "$NH:$B/references/operating.md")" ]; ok $? "operating.md is the same blob at the old head and at the new head"

echo
echo "CHECKS: $checks; failed: $failed"
[ "$failed" = 0 ]
