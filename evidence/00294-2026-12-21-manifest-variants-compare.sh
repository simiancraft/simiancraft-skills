#!/usr/bin/env bash
# Compares two transcripts of 00294-2026-12-21-manifest-variants-v3.sh case by case.
#   00294-2026-12-21-manifest-variants-compare.sh <transcript at the earlier commit> <transcript at the later commit>
# A case is the text from its "---- case NN" line to the next blank line. Prints one line per
# case that differs, with the differing lines, then a tally. Reads the two files and nothing else.
set -u
A=$1; B=$2
T=$(mktemp -d)
split() { awk -v d="$2" '/^---- case [0-9]+:/ {id=$3; sub(":","",id); f=d"/"id} /^$/ {f=""} f {print > f}' "$1"; }
mkdir "$T/a" "$T/b"; split "$A" "$T/a"; split "$B" "$T/b"
echo "== earlier: $(head -1 "$A" | sed 's/; 20.*//')   sha256 $(sha256sum "$A" | cut -c1-16)"
echo "== later:   $(head -1 "$B" | sed 's/; 20.*//')   sha256 $(sha256sum "$B" | cut -c1-16)"
echo "== cases in the earlier transcript: $(ls "$T/a" | wc -l); in the later: $(ls "$T/b" | wc -l)"
same=0; differ=0; ids=""
for id in $(ls "$T/a"); do
  if cmp -s "$T/a/$id" "$T/b/$id"; then same=$((same+1)); else
    differ=$((differ+1)); ids="$ids $id"
    echo "case $id differs: $(head -1 "$T/b/$id" | sed 's/^---- case [0-9]*: //')"
    diff "$T/a/$id" "$T/b/$id" | grep '^[<>]' | sed -e 's/^< /    earlier: /' -e 's/^> /    later:   /'
  fi
done
echo "== the same in $same cases; different in $differ:$ids"
echo "== among cases 01 to 44 (those of v2), different:$(for i in $ids; do [ "$i" -le 44 ] && printf ' %s' "$i"; done)"
echo "== lines outside any case that differ:"
diff <(awk '/^---- case/ {c=1} /^$/ {c=0} !c' "$A") <(awk '/^---- case/ {c=1} /^$/ {c=0} !c' "$B") | grep '^[<>]' | sed -e 's/^< /    earlier: /' -e 's/^> /    later:   /'
