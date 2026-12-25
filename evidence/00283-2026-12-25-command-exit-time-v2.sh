#!/usr/bin/env bash
# Probe for issue 279: how long does the command of the test
#   "keeps the answer of an agent that exited in time, though something it detached held its output past the cap"
# take to exit? Since a0cc7f1 the test gives it a 5000 ms cap of its own; a command that exits later
# is killed at the cap and the test fails at `expect(run.timedOut).toBeUndefined()`.
#
#   bash command-exit-time-v2.sh <checkout> <spinning shells> [runs]
#
# Version 2 of command-exit-time.sh, for the test as it is at a0cc7f1: the child sleeps 7 s, the
# limit counted is 5000 ms, the number of spinning shells is an argument (0 for none, and then
# nothing is pinned), and the processor is taken from PROBE_PROCESSOR (5 when unset).
#
# The command is the string the test file at the checkout builds (the probe prints whether the file
# holds both halves of it), run as the test runs it (`sh -c <string>`) under `setsid --wait`, in a new
# directory per run, with the child's output sent to /dev/null so the probe does not wait for it.
# With spinning shells, each run is pinned to the processor with `taskset` beside that many shells
# that spin on the same processor for the length of the probe. The probe deletes nothing; each child
# ends by itself after 7 s.
set -u
checkout=$1; spin=$2; runs=${3:-20}
cpu=${PROBE_PROCESSOR:-5}
file=$checkout/skills/fix-github-issue/lib/agent.timeout.test.ts
a="setsid sh -c 'ps -o sid= -p \$\$ > child.sid; echo \$\$ > child.pid; exec sleep 7' & "
b='while [ ! -s child.pid ]; do sleep 0.02; done; exit 0'
echo "command-exit-time at $(git -C "$checkout" rev-parse HEAD), $runs runs beside $spin spinning shells"
where=""; [ "$spin" -gt 0 ] && where="; processor $cpu"
echo "detail load average when the probe began: $(cut -d' ' -f1-3 /proc/loadavg), on $(nproc) processors$where"
echo "RESULT the test file holds the first half of the command: $(grep -cF "$a" "$file")"
echo "RESULT the test file holds the second half of the command: $(grep -cF "$b" "$file")"
echo "RESULT the test file sets the cap this many times to 5000: $(grep -cF 'agentTimeout.ms = 5000;' "$file")"
pin=()
spinners=()
if [ "$spin" -gt 0 ]; then
  pin=(taskset -c "$cpu")
  for _ in $(seq "$spin"); do taskset -c "$cpu" sh -c 'while :; do :; done' & spinners+=($!); done
fi
times=(); own=0
for r in $(seq "$runs"); do
  dir=$(mktemp -d)
  began=${EPOCHREALTIME/./}
  (cd "$dir" && "${pin[@]}" setsid --wait sh -c "$a$b" > /dev/null 2>&1)
  rc=$?
  ms=$(( (${EPOCHREALTIME/./} - began) / 1000 ))
  times+=("$ms")
  [ "$rc" -eq 0 ] && [ "$(tr -d ' ' < "$dir/child.sid")" = "$(cat "$dir/child.pid")" ] && own=$((own + 1))
done
for s in "${spinners[@]}"; do kill "$s" 2>/dev/null; done
sorted=$(printf '%s\n' "${times[@]}" | sort -n)
echo "detail exit after, in ms, each run in order: ${times[*]}"
echo "detail least $(printf '%s\n' "$sorted" | head -n 1) ms, median $(printf '%s\n' "$sorted" | sed -n "$(( (runs + 1) / 2 ))p") ms, most $(printf '%s\n' "$sorted" | tail -n 1) ms"
echo "RESULT runs that exited 0 with the child leading a session of its own: $own of $runs"
echo "RESULT runs that took 5000 ms or longer: $(printf '%s\n' "${times[@]}" | awk '$1 >= 5000' | wc -l) of $runs"
exit 0
