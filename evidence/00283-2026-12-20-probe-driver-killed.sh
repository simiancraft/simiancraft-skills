#!/usr/bin/env bash
# Probe for issue 279: a driver that runs as a systemd user service and is killed with SIGKILL,
# so it stops nothing itself. What happens to the agent it had started, and to that agent's
# detached child?
#
#   bash probe-driver-killed.sh <checkout> <directory holding probe-stop.ts> [kill|exit]
#
# The driver is `bun probe-stop.ts hold`, started as a transient service of its own. With `kill`
# (the default) the probe sends SIGKILL to that unit's main process and to nothing else; with
# `exit` the driver is `hold-then-exit` and ends by itself with exit code 1. Whatever is left when
# the probe is done, it kills by process group.
set -u
checkout=$1
probes=$2
how=${3:-kill}
case=hold; [ "$how" = exit ] && case=hold-then-exit
unit="probe279-driver-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n').service"
dir=$(mktemp -d)
echo "probe-driver-killed ($how) at $(git -C "$checkout" rev-parse HEAD)"
systemd-run --user --quiet --collect --unit="$unit" --working-directory="$checkout" \
  --setenv=PATH="$PATH" --setenv=PROBE_DIR="$dir" bun "$probes/probe-stop.ts" "$case"
for _ in $(seq 100); do [ -s "$dir/child.pid" ] && [ -s "$dir/agent.pid" ] && break; sleep 0.1; done
agent=$(cat "$dir/agent.pid"); child=$(cat "$dir/child.pid")
driver=$(systemctl --user show -p MainPID --value "$unit")
cg() { sed 's#.*/##; s/-[0-9a-f]\{8\}\.scope/-<8 hex>.scope/; s/probe279-driver-[0-9a-f]*/probe279-driver-<8 hex>/' "/proc/$1/cgroup" 2>/dev/null || echo "(gone)"; }
alive() { [ -d "/proc/$1" ] && [ "$(awk '{print $3}' "/proc/$1/stat" 2>/dev/null)" != Z ] && echo true || echo false; }
echo "RESULT before: driver in $(cg "$driver")"
echo "RESULT before: agent in $(cg "$agent")"
echo "RESULT before: detached child in $(cg "$child")"
if [ "$how" = exit ]; then
  sleep 4.5; when="3 s after the driver exited 1 by itself"
else
  systemctl --user kill --kill-whom=main --signal=SIGKILL "$unit"
  sleep 3; when="3 s after the driver got SIGKILL"
fi
echo "RESULT $when: driver running: $(alive "$driver")"
echo "RESULT $when: agent running: $(alive "$agent")"
echo "RESULT $when: detached child running: $(alive "$child")"
# Each leads a process group the probe's own driver started; the groups are killed whole.
for p in "$agent" "$child"; do
  if kill -KILL -- "-$p" 2>/dev/null; then echo "detail the probe killed process group $p itself"; fi
done
systemctl --user reset-failed "$unit" 2>/dev/null
rm -rf "$dir"
