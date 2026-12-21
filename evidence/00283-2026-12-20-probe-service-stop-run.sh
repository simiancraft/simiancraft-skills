#!/usr/bin/env bash
# Probe for issue 279: `systemctl --user stop` of a service whose main process is a driver that has
# the run's own stop handler installed (installStopHandler in stop.ts) and has runAgent in flight.
# How does runAgent end: by throwing RunStopping (the run knew it was stopping), or by returning an
# exit code (the run saw the command die before it heard of the stop)?
#
#   bash probe-service-stop-run.sh <checkout> <directory holding probe-stop-v2.ts> [trials]
set -u
checkout=$1; probes=$2; trials=${3:-10}
echo "probe-service-stop-run at $(git -C "$checkout" rev-parse HEAD), $trials trials"
declare -A tally
for t in $(seq "$trials"); do
  dir=$(mktemp -d)
  unit="probe279-stoprun-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n').service"
  systemd-run --user --quiet --collect --unit="$unit" --working-directory="$checkout" \
    --setenv=PATH="$PATH" --setenv=PROBE_DIR="$dir" bun "$probes/probe-stop-v2.ts" hold-handled
  for _ in $(seq 100); do [ -s "$dir/child.pid" ] && [ -s "$dir/agent.pid" ] && break; sleep 0.1; done
  agent=$(cat "$dir/agent.pid"); child=$(cat "$dir/child.pid")
  where=$(sed 's#.*/##; s/-[0-9a-f]\{8\}\.scope/-<8 hex>.scope/; s/probe279-stoprun-[0-9a-f]*/probe279-stoprun-<8 hex>/' "/proc/$agent/cgroup" 2>/dev/null)
  sleep 0.3
  systemctl --user stop "$unit"
  sleep 0.3
  out=$(cat "$dir/outcome" 2>/dev/null || echo "the driver ended before it wrote an outcome")
  left=false; { [ -d "/proc/$agent" ] || [ -d "/proc/$child" ]; } && left=true
  echo "detail trial $t: the command ran in $where; runAgent $out; anything left running after the stop returned: $left"
  tally[$out]=$(( ${tally[$out]:-0} + 1 ))
  for p in "$agent" "$child"; do kill -KILL -- "-$p" 2>/dev/null; done
  systemctl --user reset-failed "$unit" 2>/dev/null
  rm -rf "$dir"
done
echo "RESULT the command ran in: $where"
for k in "${!tally[@]}"; do echo "RESULT runAgent $k: ${tally[$k]} of $trials"; done | sort
