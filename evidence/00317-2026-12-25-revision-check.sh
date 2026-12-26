#!/usr/bin/env bash
# What one revision of a branch changes on top of the commit before it, and what it leaves as it was.
#
#   00317-2026-12-25-revision-check.sh <base> <earlier commit> <later commit>
#
# Run from any clone that holds the three commits. It reads git only.
set -u
base=$(git rev-parse "$1"); from=$(git rev-parse "$2"); to=$(git rev-parse "$3")
f=$(echo "$from" | cut -c1-7); t=$(echo "$to" | cut -c1-7)
echo "# what the revision $t changes on top of $f, and what it leaves as it was"
echo "# captured $(date -u +%Y-%m-%dT%H:%M:%SZ); $(git --version)"
echo
echo "\$ git log --format=\"%H %P%n  %s\" $base..$to"
git log --format="%H %P%n  %s" "$base..$to"
echo
echo "\$ git diff --numstat $from $to"
git diff --numstat "$from" "$to"
echo
echo "\$ git diff --numstat $base $to"
git diff --numstat "$base" "$to"
echo
echo "# blob of each file the change touches, at $f and at $t"
git diff --name-only "$base" "$to" | while read -r path; do
  a=$(git rev-parse -q --verify "$from:$path" | cut -c1-12); b=$(git rev-parse -q --verify "$to:$path" | cut -c1-12)
  [ "$a" = "$b" ] && w='same blob ' || w='DIFFERENT '
  echo "$w ${a:-(absent)} ${b:-(absent)}  $path"
done
echo
echo "\$ git merge-base --is-ancestor $from $to; echo \$?"
git merge-base --is-ancestor "$from" "$to"; echo $?
echo
echo "# lines beginning it( or describe( in the test files the revision touches, $f against $t (a line in a loop declares more than one case)"
git diff --name-only "$from" "$to" | grep '\.test\.ts$' | while read -r path; do
  git show "$from:$path" 2>/dev/null | grep -E "^\s*(it|describe)\(" | sed 's/^ *//' | sort > /tmp/revision-check.$$.a
  git show "$to:$path" | grep -E "^\s*(it|describe)\(" | sed 's/^ *//' | sort > /tmp/revision-check.$$.b
  echo "$path: $(grep -c '^it(' /tmp/revision-check.$$.a) it( line(s) at $f, $(grep -c '^it(' /tmp/revision-check.$$.b) at $t; titles added:"
  comm -13 /tmp/revision-check.$$.a /tmp/revision-check.$$.b | sed 's/^/    > /'
  echo "  titles removed:"; comm -23 /tmp/revision-check.$$.a /tmp/revision-check.$$.b | sed 's/^/    < /'
done
rm -f /tmp/revision-check.$$.a /tmp/revision-check.$$.b
echo
echo "\$ git diff $from $to -- '*.ts' ':!*.test.ts'    # every production line the revision changes"
git diff "$from" "$to" -- '*.ts' ':!*.test.ts'
