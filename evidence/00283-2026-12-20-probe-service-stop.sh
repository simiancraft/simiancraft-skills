#!/usr/bin/env bash
# Probe for issue 279: `systemctl --user stop` of a service whose main process is a driver with a
# SIGTERM handler. When that handler runs, is the command the driver started still running, or has
# systemd already taken it down?
#
#   bash probe-service-stop.sh <checkout> [trials]
#
# The driver is written to a temporary directory. It imports the checkout's agent.ts; where that
# exports inScope() and scopeAvailable() answers true it starts the command the way runAgentOnce
# does (setsid, then a scope), and elsewhere under setsid alone. The command is a shell that exits
# at once on SIGTERM. On SIGTERM the driver writes whether the command is running, then exits 0.
set -u
checkout=$1; trials=${2:-10}
echo "probe-service-stop at $(git -C "$checkout" rev-parse HEAD), $trials trials"
alive_n=0; gone_n=0; where=
for t in $(seq "$trials"); do
  dir=$(mktemp -d)
  cat > "$dir/driver.ts" <<TS
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const agent = await import('$checkout/skills/fix-github-issue/lib/agent.ts');
const cmd = ['sh', '-c', 'trap "exit 0" TERM; echo \$\$ > agent.pid; while :; do :; done'];
const scoped = typeof agent.inScope === 'function' && agent.scopeAvailable();
const argv = scoped ? agent.inScope(agent.scopeUnit(9279, 'worker'), cmd) : cmd;
Bun.spawn([agent.SETSID ?? 'setsid', ...argv], { stdout: 'ignore', stderr: 'ignore' });
while (!existsSync('agent.pid') || readFileSync('agent.pid', 'utf8').trim() === '') await Bun.sleep(10);
const pid = Number(readFileSync('agent.pid', 'utf8'));
const running = () => {
  try {
    const raw = readFileSync('/proc/' + pid + '/stat', 'utf8');
    return raw.slice(raw.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch {
    return false;
  }
};
process.on('SIGTERM', () => {
  writeFileSync('at-sigterm', String(running()));
  process.exit(0);
});
writeFileSync('ready', readFileSync('/proc/' + pid + '/cgroup', 'utf8').trim().split('/').pop() ?? '');
await Bun.sleep(60_000);
TS
  unit="probe279-stop-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n').service"
  systemd-run --user --quiet --collect --unit="$unit" --working-directory="$dir" --setenv=PATH="$PATH" bun "$dir/driver.ts"
  for _ in $(seq 100); do [ -s "$dir/ready" ] && break; sleep 0.1; done
  where=$(sed 's/-[0-9a-f]\{8\}\.scope/-<8 hex>.scope/; s/probe279-stop-[0-9a-f]*/probe279-stop-<8 hex>/' "$dir/ready")
  sleep 0.3
  systemctl --user stop "$unit"
  sleep 0.5
  seen=$(cat "$dir/at-sigterm" 2>/dev/null || echo "no handler ran")
  pid=$(cat "$dir/agent.pid")
  after=false; [ -d "/proc/$pid" ] && after=true
  echo "detail trial $t: the command ran in $where; running when the driver's SIGTERM handler ran: $seen; running 0.5 s after the stop returned: $after"
  [ "$seen" = true ] && alive_n=$((alive_n + 1)); [ "$seen" = false ] && gone_n=$((gone_n + 1))
  [ "$after" = true ] && kill -KILL -- "-$pid" 2>/dev/null
  systemctl --user reset-failed "$unit" 2>/dev/null
  rm -rf "$dir"
done
echo "RESULT the command ran in: $where"
echo "RESULT trials in which the command was still running when the driver's SIGTERM handler ran: $alive_n of $trials"
echo "RESULT trials in which it was already gone: $gone_n of $trials"
