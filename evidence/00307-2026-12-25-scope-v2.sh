#!/usr/bin/env bash
# The extent of the change and of its revision, read from git only; nothing is run or written.
#   00307-2026-12-25-scope-v2.sh <base> <reviewed> <head>      (from any checkout of the repository)
# <base> is the commit the branch was cut from, <reviewed> the commit a review last read, <head>
# the commit under proof.
set -u
export LC_ALL=C   # byte order for sort and comm; the em dash is matched by its three UTF-8 bytes
BASE=$(git rev-parse "$1^{commit}"); REVIEWED=$(git rev-parse "$2^{commit}"); HEAD_=$(git rev-parse "$3^{commit}")
D=skills/burn-down-github-issues
T=$D/lib/admission.test.ts
echo "# Scope of the change, from git"
echo "# base     $BASE"
echo "# reviewed $REVIEWED"
echo "# head     $HEAD_"
echo "# git $(git --version | cut -d' ' -f3); captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"

added() { git diff "$1" "$2" | grep '^+' | grep -v '^+++ [b/]'; }   # every added line, the file headers aside
echo "control: the em dash pattern counts $(printf 'a line with \xe2\x80\x94 in it\n' | grep -c $'\xe2\x80\x94') in a line that holds one"
range() { # range <name> <from> <to>
  echo; echo "== $1: $2..$3 =="
  echo "\$ git diff --numstat ${2:0:7} ${3:0:7}      (added, removed, path)"
  git diff --numstat "$2" "$3"
  local total outside
  total=$(git diff --name-only "$2" "$3" | wc -l)
  outside=$(git diff --name-only "$2" "$3" | grep -vc "^$D/")
  echo "changed paths: $total; outside $D/: $outside"
  echo "added lines: $(added "$2" "$3" | wc -l); added lines holding an em dash (U+2014): $(added "$2" "$3" | grep -c $'\xe2\x80\x94')"
}
range 'the whole change' "$BASE" "$HEAD_"
range 'the revision' "$REVIEWED" "$HEAD_"

echo; echo "== files the revision is said to leave alone: blob at the reviewed commit, blob at the head =="
for f in loop.ts loop.source.test.ts lib/preflight.test.ts references/state-machine.md; do
  a=$(git rev-parse "$REVIEWED:$D/$f"); b=$(git rev-parse "$HEAD_:$D/$f")
  if [ "$a" = "$b" ]; then same='same blob'; else same='DIFFERENT'; fi
  printf '%-32s %s %s  %s\n' "$f" "$a" "$b" "$same"
done

titles() { git show "$1:$T" | grep -E "^\s*(it|test)\(" | sed -E "s/^\s*(it|test)\('//; s/', (async )?\(\) => \{\$//"; }
echo; echo "== test titles in lib/admission.test.ts (lines that open with it( or test() =="
for pair in "base:$BASE" "reviewed:$REVIEWED" "head:$HEAD_"; do
  printf '%-9s %s\n' "${pair%%:*}" "$(titles "${pair##*:}" | wc -l)"
done
echo "titles at the head that are not at the reviewed commit:"
comm -13 <(titles "$REVIEWED" | sort) <(titles "$HEAD_" | sort) | sed 's/^/  + /'
echo "titles at the reviewed commit that are not at the head: $(comm -23 <(titles "$REVIEWED" | sort) <(titles "$HEAD_" | sort) | wc -l)"
echo "titles at the reviewed commit that are not at the base: $(comm -13 <(titles "$BASE" | sort) <(titles "$REVIEWED" | sort) | wc -l); at the base and not at the reviewed commit: $(comm -23 <(titles "$BASE" | sort) <(titles "$REVIEWED" | sort) | wc -l)"
