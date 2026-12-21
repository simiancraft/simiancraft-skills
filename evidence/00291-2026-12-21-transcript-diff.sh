#!/usr/bin/env bash
# Compares the transcripts stored for this pull request at an earlier commit with the ones stored
# at a later commit, pair by pair, with what varies from run to run taken out: commit ids, every
# millisecond and second figure, port numbers (the flow site takes whatever port the operating
# system gives it), scratch directory names, and bun's version line timings. Prints, per pair, how
# many lines are only in one of the two, those lines (each indented line prefixed with the case
# that printed it), and a count of them by case. Reads files; touches nothing.
# It closes with the SHA-256 (first 16 characters) of each screenshot stored earlier beside the one
# stored at the later commit.
# usage: transcript-diff.sh <dir> <earlier short commit> <later short commit>
#   <dir> holds <name>-at-<commit>.txt files (with or without the 00291-2026-12-21- prefix)
set -u
DIR=$1; A=$2; B=$3
norm() { sed -E -e 's/\b[0-9a-f]{40}\b/<commit>/g' -e "s/\b($A|$B)\b/<commit>/g" \
  -e 's/[0-9]+(\.[0-9]+)? ?ms/N ms/g' -e 's/\b[0-9]+\.[0-9]+ s\b/N s/g' -e 's/\[[0-9.]+ ?s\]/[N s]/g' \
  -e 's#/tmp/pw-smoke-[A-Za-z0-9]+#<scratch>#g' -e 's/127\.0\.0\.1:[0-9]+/127.0.0.1:PORT/g' \
  -e 's/\b[1-6][0-9]{4}\b/PORT/g' -e 's/(N to )?N ms/N ms/g' "$1" \
  | awk '/^(ok  |FAIL) /{c=$2} /^ {6}/{print "[" c "]" $0; next} {print}'; }
total=0
for a in "$DIR"/*-at-"$A".txt; do
  name=$(basename "$a" | sed -E "s/^00291-2026-12-21-//; s/-at-$A\.txt$//")
  b=$(dirname "$a")/$(basename "$a" | sed "s/-at-$A\.txt$/-at-$B.txt/")
  [ -f "$b" ] || { echo "== $name: no later transcript =="; continue; }
  x=$(mktemp); y=$(mktemp); norm "$a" > "$x"; norm "$b" > "$y"
  only_a=$(diff "$x" "$y" | grep -c '^<'); only_b=$(diff "$x" "$y" | grep -c '^>')
  echo "== $name: $(wc -l < "$x") lines earlier, $(wc -l < "$y") later; only in the earlier $only_a, only in the later $only_b =="
  diff "$x" "$y" | grep -E '^[<>]' | sed -E 's/^</   earlier:/; s/^>/   later:  /' | cut -c1-260
  if [ $((only_a + only_b)) -gt 0 ]; then
    echo "   -- the differing lines, by the case that printed them (lines outside a case count as 'no case') --"
    diff "$x" "$y" | grep -E '^[<>]' | sed -E 's/^([<>]) \[([^]]+)\].*/\1 \2/; t; s/^([<>]) .*/\1 no case/' | sed -E 's/^</earlier/; s/^>/later/' | sort | uniq -c | sed 's/^/   /'
  fi
  total=$((total + only_a + only_b)); rm -f "$x" "$y"
done
echo; echo "lines that differ across all pairs: $total"
echo; echo "== screenshots: <name>.png stored earlier against <name>-at-$B.png =="
same=0; other=0
for b in "$DIR"/*shot-*-at-"$B".png; do
  [ -f "$b" ] || continue
  a=$(dirname "$b")/$(basename "$b" | sed "s/-at-$B\.png$/.png/")
  x=$(sha256sum < "$a" | cut -c1-16); y=$(sha256sum < "$b" | cut -c1-16)
  if [ "$x" = "$y" ]; then same=$((same+1)); r='same bytes'; else other=$((other+1)); r='DIFFERENT bytes'; fi
  echo "$(basename "$a" | sed -E 's/^00291-2026-12-21-//'): $x $y $r"
done
echo "screenshots with the same bytes: $same; with different bytes: $other"
