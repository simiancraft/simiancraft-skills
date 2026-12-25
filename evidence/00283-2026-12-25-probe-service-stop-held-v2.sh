#!/usr/bin/env bash
# Probe for issue 279: a driver that runs as a systemd user service with the run's own stop handler
# installed (installStopHandler in stop.ts) and runAgent in flight, where the command has a detached
# child that ignores SIGTERM (its trap is set before its pid is written). The service is told to
# stop. When the handler has released the lane locks and calls its last callback, is that child
# still running, and how long did the handler take to get there?
#
#   bash probe-service-stop-held-v2.sh <checkout> <directory holding probe-stop-v4.ts> <how> [trials]
#
# <how> is one of:
#   stop             systemctl --user stop <the driver's service>
#   term             SIGTERM to the service's main process alone (systemd is not asked to stop anything)
#   stop-show-fails  as stop, with a `systemctl` first on the driver's PATH that exits 1 for every
#                    `show` and passes every other call through: a manager that does not answer
#                    the question "what is in this scope"
#
# Version 2 keeps the three above, with three differences in what is done and printed: the unit's
# state at the release is asked of the real systemctl (version 1 asked through the stand-in and
# printed `unknown`), the survivor line is printed whole, and temporary directories are left under
# $TMPDIR (the probe deletes nothing). It appends one:
#   stop-nothing-reads  as stop-show-fails, and the checkout's agent.ts can read no cgroup either
#                       (PROBE_NO_CGROUP=1, see probe-stop-v4.ts): nothing says what is in the scope
#
# Whatever is left running when a trial is done, the probe kills by process group.
set -u
checkout=$1; probes=$2; how=$3; trials=${4:-5}
echo "probe-service-stop-held-v2 ($how) at $(git -C "$checkout" rev-parse HEAD), $trials trials"
servicepath=$PATH
real=$(command -v systemctl)
nocgroup=0
[ "$how" = stop-nothing-reads ] && nocgroup=1
if [ "$how" = stop-show-fails ] || [ "$how" = stop-nothing-reads ]; then
  shim=$(mktemp -d)
  printf '#!/bin/sh\nfor a in "$@"; do [ "$a" = show ] && exit 1; done\nexec %s "$@"\n' "$real" > "$shim/systemctl"
  chmod +x "$shim/systemctl"
  servicepath="$shim:$PATH"
fi
declare -A childs bands survived outcomes
for t in $(seq "$trials"); do
  dir=$(mktemp -d)
  unit="probe279-held-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n').service"
  systemd-run --user --quiet --collect --unit="$unit" --working-directory="$checkout" \
    --setenv=PATH="$servicepath" --setenv=PROBE_DIR="$dir" --setenv=PROBE_NO_CGROUP="$nocgroup" \
    --setenv=PROBE_REAL_SYSTEMCTL="$real" bun "$probes/probe-stop-v4.ts" hold-handled-ignores-term
  for _ in $(seq 100); do [ -s "$dir/child.pid" ] && [ -s "$dir/agent.pid" ] && break; sleep 0.1; done
  agent=$(cat "$dir/agent.pid"); child=$(cat "$dir/child.pid")
  where=$(sed 's#.*/##; s/-[0-9a-f]\{8\}\.scope/-<8 hex>.scope/; s/probe279-held-[0-9a-f]*/probe279-held-<8 hex>/' "/proc/$agent/cgroup" 2>/dev/null)
  sleep 0.3
  stopper=
  if [ "$how" = term ]; then
    systemctl --user kill --kill-whom=main --signal=SIGTERM "$unit"
  else
    systemctl --user stop "$unit" & stopper=$!
  fi
  for _ in $(seq 300); do [ -s "$dir/released.line" ] && break; sleep 0.1; done
  for _ in $(seq 60); do [ -s "$dir/log" ] && break; sleep 0.1; done
  if [ -s "$dir/released.line" ]; then
    read -r took childrunning commandrunning state populated < "$dir/released.line"
  else
    took=-1; childrunning="not read"; commandrunning="not read"; state="not read"; populated="the handler never reached its last callback in 30 s"
  fi
  out=$(cat "$dir/outcome" 2>/dev/null || echo "the driver ended before it wrote an outcome")
  said=none; grep -q 'survived SIGKILL' "$dir/log" 2>/dev/null && said="\"$(grep 'survived SIGKILL' "$dir/log" | head -1 | sed 's/^ *//')\""
  if [ "$took" -lt 0 ]; then band="never"; elif [ "$took" -lt 2000 ]; then band="under 2 s"; elif [ "$took" -lt 9000 ]; then band="2 to 9 s"; else band="9 s or more"; fi
  echo "detail trial $t: the command ran in $where; locks released $took ms after the signal; child running then: $childrunning; command running then: $commandrunning; the command's unit then: $state, its cgroup: $populated; survivors logged: $said; runAgent $out"
  childs[$childrunning]=$(( ${childs[$childrunning]:-0} + 1 ))
  bands[$band]=$(( ${bands[$band]:-0} + 1 ))
  survived[$said]=$(( ${survived[$said]:-0} + 1 ))
  outcomes[$out]=$(( ${outcomes[$out]:-0} + 1 ))
  for p in "$agent" "$child"; do kill -KILL -- "-$p" 2>/dev/null; done
  [ -n "$stopper" ] && wait "$stopper"
  systemctl --user reset-failed "$unit" 2>/dev/null
done
echo "RESULT the command ran in: $where"
for k in "${!childs[@]}"; do echo "RESULT child running when the handler had released the locks, $k: ${childs[$k]} of $trials"; done | sort
for k in "${!bands[@]}"; do echo "RESULT the handler released the locks $k after the signal: ${bands[$k]} of $trials"; done | sort
for k in "${!survived[@]}"; do echo "RESULT survivors the handler logged, $k: ${survived[$k]} of $trials"; done | sort
for k in "${!outcomes[@]}"; do echo "RESULT runAgent $k: ${outcomes[$k]} of $trials"; done | sort
exit 0
