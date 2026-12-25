#!/usr/bin/env bash
# Probe for issue 279: the reproduction from the review of 306a580. A `systemctl` is put first on
# PATH that exits 1 for the first `show` it is asked for (or, with `all`, for every `show`) and is
# the real one for every other call, so a scope can still be made and signalled, only not read.
# The test that was already there before a failed read was handled is then run by name:
#
#   bun test skills/fix-github-issue/lib/agent.timeout.test.ts -t 'stops a child that called setsid when the agent exits on its own$'
#
# (the `$` keeps the later cases, whose titles go on after "on its own", out of the run).
#
#   bash probe-first-show-fails.sh <checkout> first|all [trials]
#
# The stand-in is this probe's own, not the test helper the change adds, and the test it runs sets
# no seam: `agent.ts` finds the stand-in on PATH as it would find any `systemctl`. Each trial's
# stand-in is left in a directory of its own under $TMPDIR; the probe deletes nothing.
set -u
checkout=$1; mode=$2; trials=${3:-3}
name='stops a child that called setsid when the agent exits on its own$'
echo "probe-first-show-fails ($mode) at $(git -C "$checkout" rev-parse HEAD), $trials trials"
real=$(command -v systemctl)
passed=0; least=
for t in $(seq "$trials"); do
  shim=$(mktemp -d)
  if [ "$mode" = first ]; then cond='[ "$(wc -l < "$0.shows")" -le 1 ] && exit 1'; else cond='exit 1'; fi
  cat > "$shim/systemctl" <<SHIM
#!/bin/sh
for a in "\$@"; do
  if [ "\$a" = show ]; then
    echo >> "\$0.shows"
    $cond
  fi
done
exec $real "\$@"
SHIM
  chmod +x "$shim/systemctl"
  out=$(cd "$checkout" && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT NO_COLOR=1 PATH="$shim:$PATH" bun test skills/fix-github-issue/lib/agent.timeout.test.ts -t "$name" 2>&1)
  rc=$?
  shows=0; [ -f "$shim/systemctl.shows" ] && shows=$(wc -l < "$shim/systemctl.shows")
  [ "$rc" -eq 0 ] && passed=$((passed + 1))
  if [ -z "$least" ] || [ "$shows" -lt "$least" ]; then least=$shows; fi
  echo "detail trial $t: bun test exit code $rc; the stand-in was asked for $shows show(s); $(printf '%s\n' "$out" | grep -E '^ *[0-9]+ (pass|fail)$' | tr -s ' \n' ' ')"
  printf '%s\n' "$out" | grep -E '^\((pass|fail)\) ' | sed 's/^/detail trial '"$t"':   /'
  if [ "$rc" -ne 0 ] && [ "$t" -eq 1 ]; then
    echo "detail trial 1, the failure as bun printed it:"
    printf '%s\n' "$out" | awk '/^error:/{on=1} on{print "    " $0} /^\(fail\)/{on=0}'
  fi
done
echo "RESULT the test passed: $passed of $trials"
echo "RESULT fewest shows the stand-in was asked for in a trial: $least"
exit 0
