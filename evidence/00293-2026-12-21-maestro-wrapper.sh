#!/bin/bash
# Maestro for emulator-<port>. A start that answers "Device ... was requested, but it is not connected" never reached the
# device; it is logged to void.log beside this directory and started again (up to six starts). Other output is passed on.
o=$(mktemp)
for try in 1 2 3 4 5 6; do
  <home>/.maestro/bin/maestro --device emulator-<port> "$@" > "$o" 2>&1; rc=$?
  grep -qE 'was requested, but it is not connected|Device with id .* is not connected' "$o" || break
  echo "$(date -u +%H:%M:%S) emulator-<port> start $try never reached the device: $*" >> "$(dirname "$0")/../void.log"
  echo "(Maestro start $try never reached the device; started again)"; sleep 3
done
cat "$o"; rm -f "$o"; exit $rc
