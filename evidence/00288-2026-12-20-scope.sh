#!/usr/bin/env bash
# What the change touches, read from git alone. usage: scope.sh <base> <head>
set -u
BASE=$1; HEAD=$2
echo "base $(git rev-parse "$BASE")"; echo "head $(git rev-parse "$HEAD")"
echo; echo "== files changed (status, added, removed) =="
git diff --name-status "$BASE" "$HEAD"
git diff --numstat "$BASE" "$HEAD" | awk '{a+=$1; r+=$2} END {print NR " files, " a " lines added, " r " removed"}'
echo; echo "== paths the issue says to leave alone: blob at base, blob at head =="
for f in skills/playwright-camera-mask-testing/fixtures/person-web.png skills/playwright-camera-mask-testing/fixtures/office-empty.png skills/playwright-camera-mask-testing/fixtures/README.md skills/playwright-harness/smoke/run.mjs skills/playwright-harness/smoke/kit.mjs; do
  b=$(git rev-parse "$BASE:$f"); h=$(git rev-parse "$HEAD:$f")
  [ "$b" = "$h" ] && s=same || s=DIFFERENT
  echo "$s  $b  $h  $f"
done
echo; echo "== changed paths that name gif or gpu (GIF tooling and GPU discrimination are out of scope) =="
git diff --name-only "$BASE" "$HEAD" | grep -ciE 'gif|gpu' || true
echo "tree of skills/playwright-gif-capture at base and head:"
git rev-parse "$BASE:skills/playwright-gif-capture" "$HEAD:skills/playwright-gif-capture"
echo; echo "== the flags and the still command, as SKILL.md documents them and as the kit builds them =="
git show "$HEAD:skills/playwright-camera-mask-testing/SKILL.md" | sed -n '63,69p;78p'
node --input-type=module -e "
const k = await import(process.cwd() + '/skills/playwright-camera-mask-testing/smoke/kit.mjs');
console.log('cameraFlags():', JSON.stringify(k.cameraFlags()));
console.log('cameraFlags(\"/tmp/person-web.y4m\"):', JSON.stringify(k.cameraFlags('/tmp/person-web.y4m')));
console.log('stillFeed: ffmpeg ' + k.stillFeed('fixtures/person-web.png', '/tmp/person-web.y4m').join(' '));
console.log('movingFeed: ffmpeg ' + k.movingFeed('fixtures/person-web.png', '/tmp/subject.y4m').join(' '));
console.log('deadFeed: ffmpeg ' + k.deadFeed('fixtures/person-web.png', '/tmp/dead.y4m').join(' '));
console.log('CUTOFF', k.CUTOFF);
"
echo; echo "== added lines with a dash character U+2014 or U+2013 =="
git diff "$BASE" "$HEAD" | grep '^+' | grep -c $'\u2014\|\u2013' || true
