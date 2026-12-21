#!/usr/bin/env bash
# Read-only: what the rehearsal block's four added lines (pidof and the foreground read, after each
# run) printed in each repeat of the rehearsal capture. The capture's own transcript filters them
# out, so this reads the files it kept, one per repeat (rep-<n>.out; the whole output of the block).
# Usage: rehearsal-liveness.sh <the capture's work directory>
cd "$1" || exit 2
echo "# The rehearsal's pid and foreground reads, per repeat, from the capture's rep-<n>.out files"
echo "# For each run: crash-buffer lines, then a line holding only a pid (pidof -s), then the ResumedActivity line."
for f in rep-*.out; do
  echo; echo "== $f (sha256 $(sha256sum < "$f" | cut -c1-16))"
  awk '/^Running on / { run++; printf "-- run %d\n", run }
       run && (/FATAL EXCEPTION: |Process: com\.android\.settings/ || /^[0-9]+[ \r]*$/ || /^ *ResumedActivity/) { sub(/^ +/, ""); print "   " substr($0, 1, 150) }' "$f"
done
echo; echo "== tally"
for f in rep-*.out; do
  awk -v f="$f" '/^Running on / { run++ } run && /^[0-9]+[ \r]*$/ { pid[run] = $1 } run && /^ *ResumedActivity/ { top[run] = ($0 ~ /com\.android\.settings\//) ? "Settings" : (($0 ~ /launcher/) ? "launcher" : "other") }
       END { printf "%s: run 1 pid %s, in front %s; run 2 pid %s, in front %s\n", f, (pid[1] ? "printed" : "none"), top[1], (pid[2] ? "printed" : "none"), top[2] }' "$f"
done
