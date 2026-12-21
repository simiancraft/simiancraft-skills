#!/usr/bin/env bash
# What `kill -INT "$job"` does to a background job, by how the shell that started the job was
# itself started. No device and no adb: the job is `sleep 30`. Background for "The other stop"
# in skills/android-emulator-flow-evidence/references/video.md, whose `kill -INT "$rec"` is
# aimed at a job the recipe started with `&`.
#
#   00294-2026-12-21-shell-signal-table.sh        (start it in the foreground)
set -u
T=$(mktemp -d)
cat > "$T/job.sh" <<'J'
e=$(awk '/^SigIgn/ {print $2}' /proc/$$/status)
[ "${1:-}" = m ] && set -m
sleep 30 & p=$!; sleep 0.2
j=$(awk '/^SigIgn/ {print $2}' /proc/$p/status)
kill -INT $p; sleep 0.3
if kill -0 $p 2>/dev/null; then r="survived kill -INT"; kill $p; else r="ended by kill -INT"; fi
printf '    shell at entry ignores SIGINT: %s; its background job ignores SIGINT: %s; the job %s\n' "$(( (0x$e >> 1) & 1 ))" "$(( (0x$j >> 1) & 1 ))" "$r"
J
echo "== shell signal table; $(date -u +%Y-%m-%dT%H:%M:%SZ); bash $BASH_VERSION; /bin/sh is $(basename "$(readlink -f /bin/sh)")"
echo "A. a bash script";                               bash "$T/job.sh"
echo "B. a bash script that runs 'set -m' first";      bash "$T/job.sh" m
echo "C. bash -c with the same text";                  bash -c "$(cat "$T/job.sh")" bash
echo "D. an sh script";                                sh "$T/job.sh"
echo "E. an sh script that runs 'set -m' first";       sh "$T/job.sh" m
echo "F. a bash script started with & by another script";            ( bash "$T/job.sh" & wait $! )
echo "G. the same, running 'set -m' first";                          ( bash "$T/job.sh" m & wait $! )
rm -f "$T/job.sh"; rmdir "$T"
