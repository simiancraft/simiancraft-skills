#!/usr/bin/env bash
# Version 3 is version 2 with the start of the service name taken from PROBE_UNIT_PREFIX (default
# probe279-driver-), so the driver can run in a service whose name holds an escape or whose cgroup
# directory is spelled differently from the unit; the 8 hex digits before .service are masked.
# Probe for issue 279: a driver that runs as a systemd user service and is killed with SIGKILL,
# so it stops nothing itself. What happens to the agent it had started, and to that agent's
# detached child?
#
#   bash probe-driver-killed-v2.sh <checkout> <directory holding probe-stop-v2.ts> [kill|exit|stop|kill-ignores-term]
#
# The driver is `bun probe-stop.ts hold`, started as a transient service of its own. With `kill`
# (the default) the probe sends SIGKILL to that unit's main process and to nothing else; with
# `exit` the driver is `hold-then-exit` and ends by itself with exit code 1. Whatever is left when
# the probe is done, it kills by process group.
#
# Version 2 keeps `kill` and `exit` as they were and appends two: `stop` asks systemd to stop the
# driver's service (`systemctl --user stop`), and `kill-ignores-term` is `kill` with a detached
# child that ignores SIGTERM, followed for up to 120 s to see when that child is gone.
set -u
checkout=$1
probes=$2
how=${3:-kill}
case=hold; [ "$how" = exit ] && case=hold-then-exit; [ "$how" = kill-ignores-term ] && case=hold-ignores-term
unit="${PROBE_UNIT_PREFIX:-probe279-driver-}$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n').service"
dir=$(mktemp -d)
echo "probe-driver-killed-v3 ($how, service named ${PROBE_UNIT_PREFIX:-probe279-driver-}<8 hex>.service) at $(git -C "$checkout" rev-parse HEAD)"
systemd-run --user --quiet --collect --unit="$unit" --working-directory="$checkout" \
  --setenv=PATH="$PATH" --setenv=PROBE_DIR="$dir" bun "$probes/probe-stop-v2.ts" "$case"
for _ in $(seq 100); do [ -s "$dir/child.pid" ] && [ -s "$dir/agent.pid" ] && break; sleep 0.1; done
agent=$(cat "$dir/agent.pid"); child=$(cat "$dir/child.pid")
driver=$(systemctl --user show -p MainPID --value "$unit")
cg() { sed 's#.*/##; s/-[0-9a-f]\{8\}\.scope/-<8 hex>.scope/; s/-[0-9a-f]\{8\}\.service/-<8 hex>.service/' "/proc/$1/cgroup" 2>/dev/null || echo "(gone)"; }
alive() { [ -d "/proc/$1" ] && [ "$(awk '{print $3}' "/proc/$1/stat" 2>/dev/null)" != Z ] && echo true || echo false; }
echo "RESULT before: driver in $(cg "$driver")"
echo "RESULT before: agent in $(cg "$agent")"
echo "RESULT before: detached child in $(cg "$child")"
if [ "$how" = exit ]; then
  sleep 4.5; when="3 s after the driver exited 1 by itself"
elif [ "$how" = stop ]; then
  systemctl --user stop "$unit"
  sleep 3; when="3 s after systemctl --user stop of the driver's service returned"
else
  systemctl --user kill --kill-whom=main --signal=SIGKILL "$unit"
  sleep 3; when="3 s after the driver got SIGKILL"
fi
echo "RESULT $when: driver running: $(alive "$driver")"
echo "RESULT $when: agent running: $(alive "$agent")"
echo "RESULT $when: detached child running: $(alive "$child")"
if [ "$how" = kill-ignores-term ]; then
  began=$(date +%s); gone=false
  for _ in $(seq 240); do [ "$(alive "$child")" = false ] && { gone=true; break; }; sleep 0.5; done
  took=$(( $(date +%s) - began + 3 ))
  echo "RESULT detached child gone within 120 s of the SIGKILL: $gone"
  echo "detail detached child last seen running about $took s after the SIGKILL"
  if [ "$gone" = true ] && [ "$took" -ge 80 ]; then band="80 s or more"; elif [ "$gone" = true ]; then band="under 80 s"; else band="never, in the time watched"; fi
  echo "RESULT detached child gone after: $band"
fi
# Each leads a process group the probe's own driver started; the groups are killed whole.
for p in "$agent" "$child"; do
  if kill -KILL -- "-$p" 2>/dev/null; then echo "detail the probe killed process group $p itself"; fi
done
systemctl --user reset-failed "$unit" 2>/dev/null
rm -rf "$dir"
