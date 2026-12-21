#!/usr/bin/env bash
# What the revision and the merge of main touch, read from git alone.
# usage: scope-v2.sh <main> <reviewed> <revision> <head> <locker commit>
set -u
MAIN=$1; REVIEWED=$2; REVISION=$3; HEAD=$4; LOCKER=$5
D=skills/playwright-camera-mask-testing
for n in MAIN REVIEWED REVISION HEAD; do echo "$n $(git rev-parse "${!n}")"; done
echo; echo "== the head's parents =="
git log -1 --format='%P' "$HEAD" | tr ' ' '\n'
echo; echo "== the revision: reviewed commit to the revision commit (added, removed, file) =="
git diff --numstat "$REVIEWED" "$REVISION"
git diff --numstat "$REVIEWED" "$REVISION" | awk '{a+=$1; r+=$2} END {print NR " files, " a " lines added, " r " removed"}'
echo; echo "== what the merge brought: revision commit to the head (status, file) =="
git diff --name-status "$REVISION" "$HEAD"
echo "of those, outside skills/playwright-gif-capture/: $(git diff --name-only "$REVISION" "$HEAD" | grep -vc '^skills/playwright-gif-capture/')"
echo; echo "== the change's folder and the harness, tree at the revision commit and at the head =="
for d in "$D" skills/playwright-harness; do
  a=$(git rev-parse "$REVISION:$d"); b=$(git rev-parse "$HEAD:$d"); [ "$a" = "$b" ] && s=same || s=DIFFERENT
  echo "$s  $a  $b  $d"
done
echo "patch id of the change against its own base, before and after the merge:"
git diff "$(git merge-base "$REVISION" "$MAIN"^1 2>/dev/null || echo "$REVIEWED"^)" "$REVISION" -- "$D" skills/playwright-harness | git patch-id --stable | cut -d' ' -f1
git diff "$MAIN" "$HEAD" | git patch-id --stable | cut -d' ' -f1
echo; echo "== the whole change: main to the head (status, file) =="
git diff --name-status "$MAIN" "$HEAD"
git diff --numstat "$MAIN" "$HEAD" | awk '{a+=$1; r+=$2} END {print NR " files, " a " lines added, " r " removed"}'
echo; echo "== paths the issue says to leave alone: blob at main, blob at head =="
for f in $D/fixtures/person-web.png $D/fixtures/office-empty.png $D/fixtures/README.md skills/playwright-harness/smoke/run.mjs skills/playwright-harness/smoke/kit.mjs; do
  b=$(git rev-parse "$MAIN:$f"); h=$(git rev-parse "$HEAD:$f"); [ "$b" = "$h" ] && s=same || s=DIFFERENT
  echo "$s  $b  $h  $f"
done
echo "tree of skills/playwright-gif-capture at main and at the head:"
git rev-parse "$MAIN:skills/playwright-gif-capture" "$HEAD:skills/playwright-gif-capture"
echo; echo "== the committed strip against the stored screenshot it was taken from =="
F=$D/smoke/fixtures/moving-subject-strip.png; S=evidence/00288-2026-12-20-shot-moving-subject-strip.png
echo "committed at the head: $(git cat-file -s "$HEAD:$F") bytes, sha256 $(git show "$HEAD:$F" | sha256sum | cut -d' ' -f1)"
echo "stored at $LOCKER:  $(git cat-file -s "$LOCKER:$S") bytes, sha256 $(git show "$LOCKER:$S" | sha256sum | cut -d' ' -f1)"
echo "the stored screenshot's sidecar: $(git show "$LOCKER:$S.json" | tr -d '\n' | sed 's/  */ /g')"
echo "git blob at the head and in the store: $(git rev-parse "$HEAD:$F") $(git rev-parse "$LOCKER:$S")"
echo; echo "== the flags and the still command, as SKILL.md documents them and as the kit builds them =="
git show "$HEAD:$D/SKILL.md" | sed -n '63,69p;78p'
node --input-type=module -e "
const k = await import(process.cwd() + '/skills/playwright-camera-mask-testing/smoke/kit.mjs');
console.log('cameraFlags():', JSON.stringify(k.cameraFlags()));
console.log('cameraFlags(\"/tmp/person-web.y4m\"):', JSON.stringify(k.cameraFlags('/tmp/person-web.y4m')));
console.log('stillFeed: ffmpeg ' + k.stillFeed('fixtures/person-web.png', '/tmp/person-web.y4m').join(' '));
console.log('movingFeed: ffmpeg ' + k.movingFeed('fixtures/person-web.png', '/tmp/subject.y4m').join(' '));
console.log('deadFeed: ffmpeg ' + k.deadFeed('fixtures/person-web.png', '/tmp/dead.y4m').join(' '));
console.log('CUTOFF', k.CUTOFF, 'MOTION_LIMITS', JSON.stringify(k.MOTION_LIMITS));
"
echo; echo "== added lines with a dash character U+2014 or U+2013, main to the head =="
git diff "$MAIN" "$HEAD" | grep '^+' | grep -c $'\u2014\|\u2013' || true
