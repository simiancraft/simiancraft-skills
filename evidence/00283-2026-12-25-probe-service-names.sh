#!/usr/bin/env bash
# Probe for issue 279: a driver that runs as a transient user service whose name systemd spells
# with a backslash escape, or whose cgroup directory systemd spells differently from the unit name.
# Does the command it starts through runAgent get a scope bound to that service, and is a child the
# command detached into a session of its own still running when runAgent returns?
#
#   bash probe-service-names.sh <checkout> <directory holding probe-service-names-driver.ts> [trials]
#
# For each name below and for `cap` (the command sleeps past a 2 s cap) and `exit` (the command
# exits 0), the driver is started as a service of that name with the checkout as its working
# directory. It imports the checkout's agent.ts, so the same file runs at any commit that exports
# agentScope, agentTimeout, and runAgent. The owner is the one agent.ts reads from the driver's own
# cgroup. Units are named loop-8279-worker-*. Whatever is left when a trial is done, the probe ends
# itself (SIGKILL to the child's pid and to the service) and says so. Nothing is deleted.
set -u
checkout=$1; probes=$2; trials=${3:-1}
echo "probe-service-names at $(git -C "$checkout" rev-parse HEAD), $trials trial(s) per name and case"
r=$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
m() { sed -e "s/$r/<6 hex>/g" -e 's/-[0-9a-f]\{8\}\.scope/-<8 hex>.scope/g'; }
names=(
  "plain|probe279n-plain-$r.service"
  "one-escape|probe279n\\x2done-$r.service"
  "two-escapes|probe279n\\x2dtwo\\x2descapes-$r.service"
  "escaped-backslash|probe279n\\x5cback-$r.service"
  "underscore-first|_probe279n-$r.service"
  "two-underscores-first|__probe279n-$r.service"
  "underscore-and-escape|_probe279n\\x2dboth-$r.service"
  "dot-first|.probe279n-$r.service"
  "cpu-prefix|cpu.probe279n-$r.service"
  "memory-prefix|memory.probe279n-$r.service"
  "cgroup-prefix|cgroup.probe279n-$r.service"
  "colon|probe279n:colon-$r.service"
  "template-instance|probe279n@in\\x2dstance-$r.service"
)
bun=$(command -v bun)
bound=0; unbound=0; alive=0; total=0; notstarted=0
for entry in "${names[@]}"; do
  label=${entry%%|*}; service=${entry#*|}
  for mode in cap exit; do
    for t in $(seq "$trials"); do
      total=$((total + 1))
      dir=$(mktemp -d)
      printf '%s' "$service" > "$dir/service"
      tag="$label $mode trial $t"
      err=$(systemd-run --user --quiet --collect --unit="$service" --working-directory="$checkout" \
        --setenv=PATH="$PATH" "$bun" "$probes/probe-service-names-driver.ts" "$dir" "$mode" 2>&1)
      if [ -n "$err" ]; then
        notstarted=$((notstarted + 1))
        echo "RESULT $tag: the service was not started: $(printf '%s' "$err" | m)"
        continue
      fi
      [ "$t" = 1 ] && [ "$mode" = cap ] && echo "detail $label: the service is named $(printf '%s' "$service" | m)"
      for _ in $(seq 400); do [ -s "$dir/returned.json" ] && break; sleep 0.05; done
      cwd="$dir/wt/issue-8279"
      if [ ! -s "$dir/returned.json" ]; then
        echo "RESULT $tag: the driver wrote no result in 20 s"
      else
        dircg=$(sed 's#.*/##' "$dir/driver.cgroup" | m)
        owner=$(cat "$dir/owner.json")
        same=no; [ "$owner" = "$(SERVICE="$service" "$bun" -e 'console.log(JSON.stringify({ service: process.env.SERVICE, ours: true }))')" ] && same=yes
        childcg=$(sed 's#.*/##' "$cwd/child.cgroup")
        case $childcg in
          loop-8279-worker-*.scope)
            inscope=yes
            listed=no; tr ' ' '\n' < "$cwd/service.bound-by" | grep -qxF "$childcg" && listed=yes
            # `systemctl show --value` prints a name that holds a backslash inside double quotes
            # with each backslash doubled; the quotes and the doubling are taken off before comparing.
            binds=no; [ "$(sed -e 's/^"//; s/"$//' -e 's/\\\\/\\/g' "$cwd/scope.binds-to" 2>/dev/null)" = "$service" ] && binds=yes ;;
          *) inscope=no; listed="no scope"; binds="no scope" ;;
        esac
        sid=no; [ "$(tr -d ' ' < "$cwd/child.sid")" = "$(cat "$cwd/child.pid")" ] && sid=yes
        res=$("$bun" -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(`child running when runAgent returned: ${r.childRunning}; runAgent returned exit code ${r.run.exitCode}, timedOut ${r.run.timedOut}`)' "$dir/returned.json")
        [ "$t" = 1 ] && [ "$mode" = cap ] && echo "detail $label: the driver's cgroup directory is $dircg"
        echo "RESULT $tag: owner read is the service's name: $same; child in a scope of the command: $inscope; that scope in the service's BoundBy: $listed; the scope's BindsTo is the service: $binds; child led its own session: $sid; $res"
        [ "$listed" = yes ] && bound=$((bound + 1)) || unbound=$((unbound + 1))
        grep -q '"childRunning":true' "$dir/returned.json" && alive=$((alive + 1))
        "$bun" -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); for (const l of r.lines) if (/could not be checked|left|exceeded|survived/.test(l)) console.log("detail logged: " + l)' "$dir/returned.json" | m
      fi
      if [ -s "$cwd/child.pid" ] && kill -KILL "$(cat "$cwd/child.pid")" 2>/dev/null; then echo "detail $tag: the probe ended the child itself"; fi
      systemctl --user kill --signal=SIGKILL "$service" 2>/dev/null
      systemctl --user reset-failed "$service" 2>/dev/null
    done
  done
done
echo "RESULT in all: $total runs; service not started: $notstarted; scope bound to the service: $bound; not bound or no scope: $unbound; child running when runAgent returned: $alive"
left=$(systemctl --user list-units "*probe279n*$r*" 'loop-8279-*' --all --no-legend --plain | wc -l)
echo "RESULT units of this probe still loaded at its end: $left"
