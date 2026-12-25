#!/usr/bin/env bash
# Probe for issue 279: how systemd-run reads the value of --property=BindsTo= when the service it
# names holds a backslash, and which characters a unit name can hold at all. Reads no file of any
# checkout.
#
#   bash probe-bindsto-escapes.sh
#
# Part 1 starts a service named with a `\x2d` (as `systemd-escape` writes a `-`), and makes a scope
# bound to it three ways: the name as it is, each backslash doubled, and the name in double quotes
# with each backslash doubled. Part 2 asks systemd-run to start services whose names hold a space,
# a quote, and other characters, and prints the name the manager loaded. Part 3 prints the sentence
# of the installed systemd.unit(5) that lists the characters a unit name may hold.
# Every service the probe starts is `sleep 30` and is stopped by the probe at its end.
set -u
r=$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
m() { sed "s/$r/<6 hex>/g"; }
FLAGS="--user --scope --quiet --collect --expand-environment=no"
echo "probe-bindsto-escapes, $(systemd-run --version | head -n 1 | cut -d' ' -f1-2)"

echo; echo "Part 1: a scope bound to a service whose name holds a backslash"
service="probe279b\\x2ddash-$r.service"
systemd-run --user --quiet --collect --unit="$service" sleep 30
echo "detail the service is named $(printf '%s' "$service" | m)"
doubled=${service//\\/\\\\}
try() {
  local what=$1 value=$2 out rc
  out=$(systemd-run $FLAGS --property=BindsTo="$value" sh -c 'sed "s#.*/##" /proc/self/cgroup > "$1"; systemctl --user show --property=BoundBy --value "$2" >> "$1"' sh "$TMPDIR/scope.$r" "$service" 2>&1); rc=$?
  echo "detail $what: --property=BindsTo=$(printf '%s' "$value" | m)"
  if [ $rc -ne 0 ]; then
    echo "RESULT $what: exit code $rc: $(printf '%s' "$out" | m)"
  else
    scope=$(head -n 1 "$TMPDIR/scope.$r"); listed=no
    tail -n +2 "$TMPDIR/scope.$r" | tr ' ' '\n' | grep -qxF "$scope" && listed=yes
    echo "RESULT $what: exit code 0; the scope was made, and the service's BoundBy lists it: $listed"
  fi
}
TMPDIR=${TMPDIR:-/tmp}
try "the name as it is" "$service"
try "each backslash doubled" "$doubled"
try "in double quotes, each backslash doubled" "\"$doubled\""
try "in single quotes, as it is" "'$service'"
systemctl --user stop "$service"

echo; echo "Part 2: the unit the manager loads for a name that holds another character"
i=0
for ch in ' ' '"' "'" '%' '$' ';' '*' ','; do
  i=$((i + 1))
  asked="probe279c${i}-a${ch}b-$r.service"
  out=$(systemd-run --user --collect --unit="$asked" sleep 30 2>&1); rc=$?
  loaded=$(systemctl --user list-units "probe279c${i}-*" --all --no-legend --plain | awk '{print $1}' | tr '\n' ' ')
  echo "RESULT asked for $(printf '%s' "$asked" | m): exit code $rc; loaded: $(printf '%s' "${loaded:-nothing}" | m)"
  echo "detail systemd-run said: $(printf '%s' "$out" | tr '\n' ' ' | m)"
  for u in $loaded; do systemctl --user stop "$u" 2>/dev/null; done
done

echo; echo "Part 3: systemd.unit(5) as installed, on the characters of a unit name"
man systemd.unit 2>/dev/null | col -b | grep -B2 -A2 'ASCII letters, digits' | sed 's/^ *//'
echo
echo "RESULT units of this probe still loaded at its end: $(systemctl --user list-units 'probe279b*' 'probe279c*' --all --no-legend --plain | wc -l)"
