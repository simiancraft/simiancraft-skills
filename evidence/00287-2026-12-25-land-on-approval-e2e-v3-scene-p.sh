#!/usr/bin/env bash
# land-on-approval-e2e-v3-scene-p.sh <checkout>
#
# Scene P: scene N of 00287-2026-12-25-land-on-approval-e2e-v3.sh (beside this script) with one
# difference: the QUEUED second run of build never ends and its suite never closes. It is made by
# running a copy of that script in which scene N's `later_after 40` reads `later_after 100000`
# (the change of the head's checks would come 100000 seconds into a run that is killed at 240) and
# the scene's letter and title are changed. The copy's difference from the script is printed first.
set -u
[ $# -eq 1 ] || { echo "usage: land-on-approval-e2e-v3-scene-p.sh <checkout>" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
E2E=$HERE/00287-2026-12-25-land-on-approval-e2e-v3.sh
[ -f "$E2E" ] || E2E=$HERE/land-on-approval-e2e-v3.sh
COPY=$(mktemp)
sed -e 's/later_after 40$/later_after 100000/' \
    -e 's/scenario N "as A, with stuckCheckMinutes 0.25 (15 seconds): a second run of build sits QUEUED in an open suite, and 40 seconds into the run it ends in failure and its suite closes"/scenario P "as N, and the QUEUED second run of build never starts and its suite never closes"/' \
    -e 's/ONLY=${2:-ABCDEFGHIJKLMNO}/ONLY=${2:-P}/' "$E2E" > "$COPY"
echo "\$ diff 00287-2026-12-25-land-on-approval-e2e-v3.sh <the copy that is run>"
diff "$E2E" "$COPY"
echo
bash "$COPY" "$1" P
rm -f "$COPY"
