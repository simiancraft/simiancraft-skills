#!/usr/bin/env bash
# Usage: 00113-2026-12-20-mutants.sh <checkout of the head, one this script may edit> <path to 00113-2026-12-20-callers-probe.ts>
# Applies three edits to skills/fix-github-issue/lib/callbacks.ts, one at a time, runs the committed
# stop.test.ts against each, and restores the file. The checkout's path is printed as <checkout>.
set -u
D=$(cd "$1" && pwd -P); PROBE=$2
F=skills/fix-github-issue/lib/callbacks.ts
cd "$D" || exit 2
scrub() { sed "s#$D#<checkout>#g" | sed 's/\x1b\[[0-9;]*m//g'; }
echo "checkout at $(git rev-parse HEAD); file blob $(git rev-parse HEAD:$F)"
run() {
  echo; echo "----- $1"
  git diff --stat -- $F | tail -1
  git diff -U1 -- $F | sed -n '5,$p'
  echo '$ env -u CLAUDECODE bun test skills/fix-github-issue/lib/stop.test.ts'
  env -u CLAUDECODE bun test skills/fix-github-issue/lib/stop.test.ts 2>&1 | scrub
  echo "exit code: ${PIPESTATUS[0]}"
}
echo; echo "===== M0: the head as committed (no edit)"
run "M0"

echo; echo "===== M1: the yieldToStop line deleted"
perl -0pi -e 's/\n    await yieldToStop\(`callback \$\{name\}`\);//' $F
run "M1"
git checkout -q -- $F

echo; echo "===== M2: the yieldToStop line moved inside the try"
perl -0pi -e 's/    await yieldToStop\(`callback \$\{name\}`\);\n    try \{\n/    try {\n      await yieldToStop(`callback \${name}`);\n/' $F
run "M2"
git checkout -q -- $F

echo; echo "===== M3: the yieldToStop line moved above the executable branch, so it gates every slot"
perl -0pi -e 's/\n    await yieldToStop\(`callback \$\{name\}`\);//; s/(  const script = join\(dir, name\);\n)/$1  await yieldToStop(`callback \${name}`);\n/' $F
run "M3"
echo '$ bun 00113-2026-12-20-callers-probe.ts   (cases s3, s4, and s5 only)'
bun "$PROBE" 2>&1 | scrub | grep -A2 -E '^s[345] '
git checkout -q -- $F
echo; echo "restored: $(git status --short | wc -l) changed files; file blob $(git hash-object $F)"
