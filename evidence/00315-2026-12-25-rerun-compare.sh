#!/usr/bin/env bash
# rerun-compare.sh <directory holding the evidence files of 00315>
# Compares what was captured at the caught-up head b0739f2 with what was captured at the proved head
# ec516e8, file against file. The probe prints no commit hash and no path of its own, so its scenes
# can be compared byte for byte; test transcripts are compared with timings removed.
set -u
cd "$1" || exit 2
p=00315-2026-12-25
scenes() { sed -n '/^## S01/,$p' "$1"; }
sum() { sha256sum | cut -c1-64; }
timeless() { sed -E 's/ ?\[[0-9.]+ ?m?s\]//g' "$1"; }
same() { if [ "$1" = "$2" ]; then echo "same"; else echo "DIFFERENT"; fi; }
echo "1. the 37 scenes at the head"
a=$(scenes $p-scene-probe-v2-at-ec516e8.txt | sum); b=$(scenes $p-scene-probe-v2-at-b0739f2.txt | sum)
echo "   at ec516e8: $(scenes $p-scene-probe-v2-at-ec516e8.txt | wc -l) lines, SHA-256 $a"
echo "   at b0739f2: $(scenes $p-scene-probe-v2-at-b0739f2.txt | wc -l) lines, SHA-256 $b   $(same $a $b)"
echo "2. the 37 scenes over the base's production files"
a=$(scenes $p-scene-probe-v2-over-main-production-files.txt | sum); b=$(scenes $p-scene-probe-v2-over-main-bb74d09-production-files.txt | sum)
echo "   over 849c3f0: $(scenes $p-scene-probe-v2-over-main-production-files.txt | wc -l) lines, SHA-256 $a"
echo "   over bb74d09: $(scenes $p-scene-probe-v2-over-main-bb74d09-production-files.txt | wc -l) lines, SHA-256 $b   $(same $a $b)"
echo "3. the scene table, made again by scene-compare-v2.py from the base at bb74d09, 71c2426 as stored, and the head at b0739f2"
t=$(mktemp -d)
scenes $p-scene-probe-v2-over-main-bb74d09-production-files.txt > "$t/main"; scenes $p-scene-probe-v2-at-71c2426.txt > "$t/reviewed"; scenes $p-scene-probe-v2-at-b0739f2.txt > "$t/head"
a=$(sum < $p-scene-table-v2.md); b=$(python3 $p-scene-compare-v2.py "$t/main" "$t/reviewed" "$t/head" | sum)
echo "   stored table SHA-256 $a"
echo "   made again   SHA-256 $b   $(same $a $b)"
echo "4. the reconcile tests, pass and fail lines with timings removed"
for pair in "reconcile-tests-at-ec516e8 reconcile-tests-at-b0739f2" "reconcile-tests-ec516e8-over-main-production-files reconcile-tests-b0739f2-over-main-bb74d09-production-files"; do
  set -- $pair
  a=$(timeless $p-$1.txt | grep -E '^\((pass|fail)\)' | sum); b=$(timeless $p-$2.txt | grep -E '^\((pass|fail)\)' | sum)
  echo "   $1: $(grep -c '^(pass)' $p-$1.txt) pass, $(grep -c '^(fail)' $p-$1.txt) fail"
  echo "   $2: $(grep -c '^(pass)' $p-$2.txt) pass, $(grep -c '^(fail)' $p-$2.txt) fail   $(same $a $b)"
done
echo "5. the 33 edits, every line but the first (which names the checkout's commit)"
a=$(tail -n +2 $p-mutants-v2.txt | sum); b=$(tail -n +2 $p-mutants-v2-at-b0739f2.txt | sum)
echo "   at ec516e8: $(tail -n 1 $p-mutants-v2.txt)"
echo "   at b0739f2: $(tail -n 1 $p-mutants-v2-at-b0739f2.txt)   $(same $a $b)"
echo "6. the probe under the five edits no test noticed, every line but the first"
a=$(tail -n +2 $p-passed-edits-v2.txt | sum); b=$(tail -n +2 $p-passed-edits-v2-at-b0739f2.txt | sum)
echo "   $(same $a $b)"
echo "7. the real-size rescue, lines that differ once the commit, hashes, the inode, and times are set aside"
strip() { sed -E 's/[0-9a-f]{12,64}/<hash>/g; s/inode [0-9]+/inode <n>/; s/modified [0-9.<>a-z]+/modified <time>/; s/[0-9]+(\.[0-9]+)? ?(ms|s)\b/<time>/g' "$1"; }
echo "   $(diff <(strip $p-real-size-rescue-at-ec516e8.txt) <(strip $p-real-size-rescue-at-b0739f2.txt) | grep -c '^[<>]') line(s) differ"
