#!/usr/bin/env bash
# Runs the scenes of 00316-2026-12-25-concurrency-e2e.sh at one checkout, each with each of the given
# argument sets, side by side, and prints the outputs in a fixed order with a summary table.
#
#   00316-2026-12-25-concurrency-e2e-capture.sh <checkout> <label> <out directory> <scenes> <argument sets>
#
# <scenes> is a comma list (work,driverless,sizing,stranded); <argument sets> is a list separated by
# `|`, where an empty set means no further argument: '|--concurrency 1|--concurrency 3'.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$1" && pwd); LABEL=$2; OUT=$3; SCENES=$4; SETS=$5
mkdir -p "$OUT"
IFS=',' read -r -a scenes <<< "$SCENES"
IFS='|' read -r -a sets <<< "$SETS|"
i=0
for scene in "${scenes[@]}"; do
  for set in "${sets[@]}"; do
    i=$((i + 1)); f="$OUT/$LABEL-$(printf '%02d' $i)-$scene"
    # shellcheck disable=SC2086
    bash "$HERE/00316-2026-12-25-concurrency-e2e.sh" "$CHECKOUT" "$scene" $set > "$f.txt" 2> "$f.err" &
  done
done
wait
echo "# The burn-down driver of one checkout, unmodified, against a stand-in tracker with fixture seats:"
echo "# how many seat turns are open at once, per scene and per set of driver arguments."
echo "# commit checked out: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ); every run started side by side with the others"
echo "# the fixture directory prints as <W> and the checkout's skills folder as <skills>"
echo
echo "summary (the fixture config says concurrency 2 and appraiserConcurrency 3 in every run):"
printf '  %-11s %-18s %-5s %s\n' scene arguments exit 'most turns open at one moment, per role; what the driver said'
for f in "$OUT/$LABEL"-*.txt; do
  scene=$(sed -n 's/^scene \([a-z]*\) at.*/\1/p' "$f")
  args=$(sed -n "s/^scene.*driver arguments after the scene's own: //p" "$f")
  status=$(grep -o 'the driver exited with status [0-9]*' "$f" | tail -1 | grep -o '[0-9]*$')
  most=$(grep -E 'turns: [0-9]+; most open' "$f" | sed -E 's/^ *([a-z]+) turns: ([0-9]+); most open at one moment: ([0-9]+)/\1 \3 (of \2)/' | paste -sd';' | sed 's/;/; /g')
  if [ "$scene" = stranded ]; then most="second run: $(grep -E 'turns: [0-9]+; most open' "$f" | tail -2 | sed -E 's/^ *([a-z]+) turns: ([0-9]+); most open at one moment: ([0-9]+)/\1 \3 (of \2)/' | paste -sd';' | sed 's/;/; /g')"; fi
  line=$(grep -E '^    \| .*(at a time|expects|unknown flag|Resuming)' "$f" | sed 's/^    | //' | paste -sd'~' | sed 's/~/ ~ /g')
  printf '  %-11s %-18s %-5s %s | %s\n' "$scene" "$args" "$status" "$most" "$line"
done
echo
for f in "$OUT/$LABEL"-*.txt; do echo "---------- $(basename "$f" .txt | sed "s/^$LABEL-//")"; cat "$f"; echo; done
echo "stderr of the runs, other than each run's own world path: $(cat "$OUT/$LABEL"-*.err | grep -vc '^world=') line(s)"
cat "$OUT/$LABEL"-*.err | grep -v '^world=' | sed 's/^/  /'
