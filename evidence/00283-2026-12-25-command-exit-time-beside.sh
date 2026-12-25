#!/usr/bin/env bash
# Probe for issue 279: command-exit-time.sh in its one-processor form (which starts two spinning
# shells on processor 5 itself), run beside more shells that spin on the same processor, so the
# command of the rewritten test can be timed with the share of a processor it has in
# `test-on-one-processor.sh <checkout> 4` and `... 8`.
#
#   bash command-exit-time-beside.sh <directory holding command-exit-time.sh> <checkout> <extra spinning shells> [runs]
#
# The probe deletes nothing; each child ends by itself after 2 s.
set -u
probes=$1; checkout=$2; extra=$3; runs=${4:-20}
echo "command-exit-time-beside: $extra more spinning shells on processor 5, $((extra + 2)) in all"
more=()
for _ in $(seq "$extra"); do taskset -c 5 sh -c 'while :; do :; done' & more+=($!); done
bash "$probes/command-exit-time.sh" "$checkout" "$runs" one-processor
for s in "${more[@]}"; do kill "$s" 2>/dev/null; done
exit 0
