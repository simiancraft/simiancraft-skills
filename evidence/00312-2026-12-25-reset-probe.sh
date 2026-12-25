#!/usr/bin/env bash
# Runs the reset probe in one checkout of simiancraft-skills and prints what it wrote.
#
#   reset-probe.sh <checkout> <reset-probe.ts.part>
#
# The checkout's skills/fix-github-issue/lib/work-lanes.test.ts gets the probe appended (restore it
# with `git checkout -- <that file>` afterwards). Every repository the probe touches is one the test
# file's own fixture makes under the system temporary directory and deletes when the run ends. A
# recording `git` is put first on PATH so the probe can list the git processes each call started.
set -u
checkout=$(cd "$1" && pwd -P)
part=$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")
work=$(mktemp -d /tmp/reset-probe-XXXXXX)
real_git=$(command -v git)
mkdir "$work/bin"
cat > "$work/bin/git" <<EOF
#!/bin/sh
[ -n "\${GIT_RECORD:-}" ] && printf '%s\n' "\$*" >> "\$GIT_RECORD"
exec $real_git "\$@"
EOF
chmod +x "$work/bin/git"
test_file=skills/fix-github-issue/lib/work-lanes.test.ts
cd "$checkout" || exit 2
if ! grep -q "describe('probe 188'" "$test_file"; then cat "$part" >> "$test_file"; fi
echo "# checkout HEAD: $(git rev-parse HEAD)"
echo "# lane.ts differs from HEAD: $(git diff --quiet HEAD -- skills/fix-github-issue/lib/lane.ts && echo no || echo "yes, it is the blob $(git hash-object skills/fix-github-issue/lib/lane.ts)")"
echo "# lane.ts blob in use: $(git hash-object skills/fix-github-issue/lib/lane.ts)"
echo "# git: $($real_git --version); bun: $(bun --version)"
echo '$ bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "probe 188"'
PROBE_OUT="$work/out.txt" GIT_RECORD="$work/git.log" PATH="$work/bin:$PATH" NO_COLOR=1 \
  bun test "$test_file" -t "probe 188" > "$work/bun.txt" 2>&1
rc=$?
grep -E '^\(pass\)|^\(fail\)|^ *[0-9]+ (pass|fail|skip)|^error|expect\(' "$work/bun.txt" | grep -E 'probe 188|^ *[0-9]+ (pass|fail)|error' | sed "s#$checkout#<checkout>#g"
echo "[bun test exit $rc]"
cat "$work/out.txt" 2>/dev/null
