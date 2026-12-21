#!/usr/bin/env bash
# Probe for issue 279: a driver started as a plain process (no service of its own) and killed
# with SIGKILL. Companion to probe-driver-killed.sh.
#
#   bash probe-driver-plain.sh <checkout> <directory holding probe-stop.ts>
set -u
checkout=$1
probes=$2
dir=$(mktemp -d)
echo "probe-driver-plain at $(git -C "$checkout" rev-parse HEAD)"
( cd "$checkout" && PROBE_DIR="$dir" exec bun "$probes/probe-stop.ts" hold ) > /dev/null 2>&1 &
driver=$!
for _ in $(seq 100); do [ -s "$dir/child.pid" ] && [ -s "$dir/agent.pid" ] && break; sleep 0.1; done
agent=$(cat "$dir/agent.pid"); child=$(cat "$dir/child.pid")
alive() { [ -d "/proc/$1" ] && [ "$(awk '{print $3}' "/proc/$1/stat" 2>/dev/null)" != Z ] && echo true || echo false; }
same() { [ "$(cat "/proc/$1/cgroup")" = "$(cat "/proc/$2/cgroup")" ] && echo true || echo false; }
echo "RESULT before: agent shares the driver's cgroup: $(same "$driver" "$agent")"
echo "RESULT before: detached child shares the driver's cgroup: $(same "$driver" "$child")"
kill -KILL "$driver"; wait "$driver" 2>/dev/null
sleep 3
echo "RESULT 3 s after the driver got SIGKILL: driver running: $(alive "$driver")"
echo "RESULT 3 s after the driver got SIGKILL: agent running: $(alive "$agent")"
echo "RESULT 3 s after the driver got SIGKILL: detached child running: $(alive "$child")"
for p in "$agent" "$child"; do
  if kill -KILL -- "-$p" 2>/dev/null; then echo "detail the probe killed process group $p itself"; fi
done
rm -rf "$dir"
