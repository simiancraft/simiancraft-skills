#!/usr/bin/env bash
# The transcripts stored at the reviewed commit against the ones stored at the head, twice, with
# 00292-2026-12-21-transcript-diff.sh (unchanged, beside this file): first as stored, then with
# the one sentence the revision reworded in smoke/webgl.mjs put back to its earlier wording in a
# temporary copy of the later transcripts. What still differs in the second pass is not that
# sentence. Reads files; writes only to a temporary directory it removes.
# usage: revision-transcript-diff.sh <dir> <earlier short commit> <later short commit>
set -u
DIR=$1; A=$2; B=$3
HERE=$(cd "$(dirname "$0")" && pwd -P)
DIFF=$HERE/transcript-diff.sh; [ -f "$DIFF" ] || DIFF=$HERE/00292-2026-12-21-transcript-diff.sh
OLD='a software renderer cannot pass the hardware check, ANGLE branding or not'
NEW='a renderer that holds a documented software marker cannot pass the hardware check, ANGLE branding or not'
echo "earlier wording: $OLD"; echo "later wording:   $NEW"
echo "lines holding the earlier wording in the earlier transcripts: $(cat "$DIR"/*-at-"$A".txt | grep -cF "$OLD"); in the later transcripts: $(cat "$DIR"/*-at-"$B".txt | grep -cF "$OLD")"
echo "lines holding the later wording in the earlier transcripts: $(cat "$DIR"/*-at-"$A".txt | grep -cF "$NEW"); in the later transcripts: $(cat "$DIR"/*-at-"$B".txt | grep -cF "$NEW")"
echo "later transcripts that still hold the earlier wording, with the count of such lines:"; grep -cF "$OLD" "$DIR"/*-at-"$B".txt | grep -v ':0$' | sed -E 's#^.*/##; s/^/  /'
echo; echo "######## pass 1: as stored ########"
bash "$DIFF" "$DIR" "$A" "$B"
T=$(mktemp -d); trap 'rm -r "$T"' EXIT
cp "$DIR"/* "$T"/
for f in "$T"/*-at-"$B".txt; do sed -i "s/$NEW/$OLD/g" "$f"; done
echo; echo "######## pass 2: the later transcripts with the sentence put back to its earlier wording ########"
bash "$DIFF" "$T" "$A" "$B" | sed "s#$T#<copy>#g"
