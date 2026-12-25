#!/usr/bin/env bash
# Probe for issue 279: how long does the command of the test
#   "keeps the answer of an agent that exited in time, though something it detached held its output past the cap"
# take to exit? The test gives it a 400 ms cap; a command that exits later is killed at the cap and
# the test fails at `expect(run.timedOut).toBeUndefined()`.
#
#   bash command-exit-time.sh <checkout> [runs] [one-processor]
#
# The command is the string the test file at the checkout builds (the probe prints whether the file
# holds both halves of it), run as the test runs it (`sh -c <string>`) under `setsid --wait`, in a new
# directory per run, with the child's output sent to /dev/null so the probe does not wait for it.
# With `one-processor`, each run is pinned to processor 5 with `taskset` beside two shells that spin
# on the same processor for the length of the probe. The probe deletes nothing; each child ends by
# itself after 2 s.
set -u
checkout=$1; runs=${2:-40}; how=${3:-}
file=$checkout/skills/fix-github-issue/lib/agent.timeout.test.ts
a="setsid sh -c 'ps -o sid= -p \$\$ > child.sid; echo \$\$ > child.pid; exec sleep 2' & "
b='while [ ! -s child.pid ]; do sleep 0.02; done; exit 0'
echo "command-exit-time${how:+ ($how)} at $(git -C "$checkout" rev-parse HEAD), $runs runs"
echo "detail load average when the probe began: $(cut -d' ' -f1-3 /proc/loadavg), on $(nproc) processors"
echo "RESULT the test file holds the first half of the command: $(grep -cF "$a" "$file")"
echo "RESULT the test file holds the second half of the command: $(grep -cF "$b" "$file")"
pin=()
spinners=()
if [ "$how" = one-processor ]; then
  pin=(taskset -c 5)
  for _ in 1 2; do taskset -c 5 sh -c 'while :; do :; done' & spinners+=($!); done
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
echo "RESULT runs that took 400 ms or longer: $(printf '%s\n' "${times[@]}" | awk '$1 >= 400' | wc -l) of $runs"
exit 0
