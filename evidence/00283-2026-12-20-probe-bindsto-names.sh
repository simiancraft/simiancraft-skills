#!/usr/bin/env bash
# Probe for issue 279: what systemd-run does with the flags the change builds when the service
# named in BindsTo= cannot be found, and when the driver's service has an escape in its name.
#
#   bash probe-bindsto-names.sh
set -u
r=$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
m() { sed "s/$r/<6 hex>/g"; }
FLAGS="--user --scope --quiet --collect --expand-environment=no"
echo "== BindsTo= names a unit the user manager does not have"
echo "\$ systemd-run $FLAGS --property=BindsTo=probe279-nosuch-<6 hex>.service true"
systemd-run $FLAGS --property=BindsTo=probe279-nosuch-$r.service true 2>&1 | m; echo "RESULT exit code: ${PIPESTATUS[0]}"
echo
echo "== the service is named with an escape, as systemd-escape writes a hyphen"
u="probe279-esc\\x2d$r.service"
systemd-run --user --quiet --collect --unit="$u" sleep 20
sleep 0.5
p=$(systemctl --user show "$u" -p MainPID --value)
echo "RESULT the last element of /proc/<pid>/cgroup for a process in it: $(sed 's#.*/##' "/proc/$p/cgroup" | m)"
echo "\$ systemd-run $FLAGS --property=BindsTo=<that name> true"
systemd-run $FLAGS --property="BindsTo=$u" true 2>&1 | m; echo "RESULT exit code: ${PIPESTATUS[0]}"
systemctl --user stop "$u"
systemctl --user reset-failed "$u" 2>/dev/null
echo
echo "== a service with a plain name, for comparison"
u="probe279-plain-$r.service"
systemd-run --user --quiet --collect --unit="$u" sleep 20
sleep 0.5
echo "\$ systemd-run $FLAGS --property=BindsTo=probe279-plain-<6 hex>.service true"
systemd-run $FLAGS --property="BindsTo=$u" true 2>&1 | m; echo "RESULT exit code: ${PIPESTATUS[0]}"
systemctl --user stop "$u"
systemctl --user reset-failed "$u" 2>/dev/null
exit 0
