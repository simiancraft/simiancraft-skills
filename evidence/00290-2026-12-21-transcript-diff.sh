#!/usr/bin/env bash
# Compares what the five interactions cases printed in two stored smoke-run transcripts (the first
# run in each, up to its closing line), with the things that vary by run taken out: every
# millisecond figure, the scratch directory name, and the commit on the first line. Prints the
# lines that still differ, and counts them. Reads two files; touches nothing.
# usage: transcript-diff.sh <earlier transcript> <later transcript>
set -u
norm() { sed -n '1,/^5 cases:/p' "$1" | sed -E -e 's/[0-9]+ ms/N ms/g' -e 's#/tmp/pw-smoke-[A-Za-z0-9]+#<scratch>#g' -e '1s/head: [0-9a-f]+/head: <commit>/'; }
A=$(mktemp); B=$(mktemp); norm "$1" > "$A"; norm "$2" > "$B"
echo "earlier: $(sed -n 1p "$1")"; echo "later:   $(sed -n 1p "$2")"
echo "lines compared: $(wc -l < "$A") earlier, $(wc -l < "$B") later"
echo; echo '== lines that differ once the varying figures are taken out =='
diff "$A" "$B" | grep -E '^[<>]' | sed -E 's/^</earlier:/; s/^>/later:  /'
echo
echo "lines only in the earlier transcript: $(diff "$A" "$B" | grep -c '^<')"
echo "lines only in the later transcript:   $(diff "$A" "$B" | grep -c '^>')"
echo "pixel lines: $(grep -c ' pixel (' "$A") earlier, $(grep -c ' pixel (' "$B") later; differing: $(diff <(grep ' pixel (' "$A") <(grep ' pixel (' "$B") | grep -c '^[<>]')"
echo "lines of the waits case that differ: $(diff "$A" "$B" | grep -E '^[<>]' | grep -cE 'waitFor|resolved|networkidle')"
echo "lines of any other case that differ: $(diff "$A" "$B" | grep -E '^[<>]' | grep -cvE 'waitFor|resolved|networkidle')"
rm -f "$A" "$B"
