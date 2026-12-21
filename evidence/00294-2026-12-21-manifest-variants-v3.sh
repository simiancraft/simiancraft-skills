#!/usr/bin/env bash
# Runs the check under "Check the bundle against its manifest" in
# skills/android-emulator-flow-evidence/references/flow-manifest.md, cut from the file at the
# checkout's HEAD and run as written, against copies of one real bundle with one thing changed
# per case. No device is used.
#
#   00294-2026-12-21-manifest-variants-v3.sh <checkout> <bundle dir> <work dir>
#
# v2: cases 01 to 30 are those of 00294-2026-12-21-manifest-variants.sh, unchanged; cases 31 to
# 44 are added for check 4; and each case's block is run a second time under sh, with one line
# saying whether the output was the same.
# v3: cases 01 to 44 are those of v2, unchanged; cases 45 to 56 are added for check 1, which at
# 451113b tests a named path with -f as well as -s. They put something other than a non-empty
# regular file at a path the manifest names.
#
# The only change to the block: "cd sign-in" becomes "cd <the case's copy>".
set -u
CHECKOUT=$1; BUNDLE=$(readlink -f "$2"); WORK=$3
SCRATCH=${SCRATCH:-/tmp/proof-232}; PORT=0
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2
block "$REF/flow-manifest.md" '^## Check the bundle against its manifest' > check.raw

S1=screenshots/01-settings.png; S2=screenshots/02-network-and-internet.png
LOOKED='.steps |= map(.verified = true | del(.gap))'
cases=0; same_sh=0
# run <id> <title> <jq filter applied after LOOKED, or "RAW" to keep the captured manifest> [shell text run inside the copy]
run() {
  local id=$1 title=$2 filter=$3 ops=${4:-}
  cases=$((cases+1))
  local d="case-$id"; mkdir "$d" && cp -r "$BUNDLE/." "$d/"
  if [ "$filter" != RAW ]; then
    jq "$LOOKED | $filter" "$BUNDLE/manifest.json" > "$d/manifest.json"
  fi
  [ -n "$ops" ] && ( cd "$d" && eval "$ops" )
  echo "---- case $id: $title"
  [ "$filter" = RAW ] && echo "    manifest: as captured" || echo "    manifest: every step verified, then: $filter"
  [ -n "$ops" ] && echo "    files:    $ops"
  echo "    steps:    $(jq -c '[.steps[] | {index, artifact, verified, gap}]' "$d/manifest.json")"
  echo "    video:    $(jq -c 'if has("video") then .video else "(key absent)" end' "$d/manifest.json")  videoGap: $(jq -c '.videoGap // "(absent)"' "$d/manifest.json")  deviceOnly: $(jq -c '.deviceOnly // "(absent)"' "$d/manifest.json")"
  echo "    bundle:   $(cd "$d" && find . -type f -printf '%P (%s) ' | tr ' ' '\n' | paste -sd' ' | sed 's/) /), /g')"
  sed "s/^cd sign-in$/cd $d/" check.raw > check.sh
  out=$( ( . ./check.sh ) 2>&1 )
  if [ -z "$out" ]; then echo "    output:   [no output]"; else printf '%s\n' "$out" | sed 's/^/    > /'; fi
  out_sh=$( sh ./check.sh 2>&1 )
  if [ "$out" = "$out_sh" ]; then echo "    under sh: the same output"; same_sh=$((same_sh+1)); else echo "    under sh: differs:"; printf '%s\n' "$out_sh" | sed 's/^/    sh> /'; fi
  echo
}

{
echo "== manifest check variants; head $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ); $(jq --version)"
echo "== paths printed as <checkout>, <scratch>, and <home>"
echo "== the bundle is the one the flow walk left on the API 34 image; manifest sha256 $(sha256sum "$BUNDLE/manifest.json" | cut -c1-64)"
echo "== the block, as cut from flow-manifest.md:"
sed 's/^/    | /' check.raw
echo
echo "######## the three step states and the three video cases"
run 01 "as captured: both stills present, nobody has looked" RAW
run 02 "after the look: both steps proven" '.'
run 03 "both steps proven and nothing declared device-only" 'del(.deviceOnly)'
run 04 "step 2 missing: artifact null with its reason, the file not kept" \
  '.steps[1] |= (.artifact = null | .verified = false | .gap = "screencap left an empty file; adb reported device not found")' "rm $S2"
run 05 "step 2 captured, not proven: the image shows another screen" \
  '.steps[1] |= (.verified = false | .gap = "the image shows the Settings home list; the tap did not land")'
run 06 "recording attempted and unusable: video null with videoGap, the file not shipped" \
  '.video = null | .videoGap = "decoded 57 of 66 frames; ffprobe reported Invalid NAL unit size"' "rm -r video"
run 07 "recording never attempted: the video key left out" 'del(.video)' "rm -r video"
run 08 "video null with no videoGap" '.video = null' "rm -r video"
run 09 "a step not proven with no gap sentence" '.steps[0].verified = false'
run 10 "step 2 missing and the recording unusable, together" \
  '.steps[1] |= (.artifact = null | .verified = false | .gap = "screencap left an empty file") | .video = null | .videoGap = "the recorder reached its 180-second limit before step 2"' "rm $S2; rm -r video"
echo "######## a bundle that contradicts its manifest"
run 11 "a named still removed from the bundle" '.' "rm $S2"
run 12 "a named still that is an empty file" '.' ": > $S2"
run 13 "two steps pointed at one file, the unused still left in place" ".steps[1].artifact = \"$S1\""
run 14 "two steps pointed at one file, the unused still removed" ".steps[1].artifact = \"$S1\"" "rm $S2"
run 15 "a PNG in screenshots/ that no step names" '.' "cp $S1 screenshots/03-extra.png"
run 16 "an unnamed file whose name has a space" '.' "cp $S1 'screenshots/03 extra shot.png'"
run 17 "the named recording removed" '.' "rm video/flow.mp4"
run 18 "the named recording is an empty file" '.' ": > video/flow.mp4"
run 19 "a step's artifact outside screenshots/" '.steps[1].artifact = "video/02-network-and-internet.png"' "mv $S2 video/"
run 20 "step 1 pointed at a file numbered 10" '.steps[0].artifact = "screenshots/10-settings.png"' "mv $S1 screenshots/10-settings.png"
run 21 "a step numbered 10 with a file numbered 10" '.steps[1].index = 10 | .steps[1].artifact = "screenshots/10-network-and-internet.png"' "mv $S2 screenshots/10-network-and-internet.png"
run 22 "a step deleted from the manifest, its still left behind" 'del(.steps[1])'
echo "######## what the check does not report (cases beyond the reference's own list)"
run 23 "a step deleted from the manifest together with its still" 'del(.steps[1])' "rm $S2"
run 24 "steps renumbered 1 and 3, the still renamed to match" '.steps[1].index = 3 | .steps[1].artifact = "screenshots/03-network-and-internet.png"' "mv $S2 screenshots/03-network-and-internet.png"
run 25 "verified true on a step whose artifact is null" '.steps[1].artifact = null' "rm $S2"
run 26 "verified true together with a gap sentence" '.steps[1].gap = "the image shows the Settings home list"'
run 27 "extra files outside screenshots/: a recorder log at the root and a frame sheet in video/" '.' "echo log > rec.log; cp $S1 video/sheet.png"
run 28 "a named recording that will not decode (cut to 1000 bytes)" '.' "head -c 1000 video/flow.mp4 > video/cut && mv video/cut video/flow.mp4"
run 29 "every step missing and no screenshots/ directory" \
  '.steps |= map(.artifact = null | .verified = false | .gap = "the emulator was not attached")' "rm -r screenshots"
run 30 "a named still that is not an image (text saved under the .png name)" '.' "echo 'error: device not found' > $S2"
echo "######## added for the head that has check 4 (cases 01 to 30 are the earlier script's, unchanged)"
run 31 "a videoGap beside a video path, the recording in place" '.videoGap = "kept for reference; the last second is cut off"'
run 32 "a videoGap with no video key" 'del(.video) | .videoGap = "never recorded"' "rm -r video"
run 33 "gap set to null beside verified true" '.steps[1].gap = null'
run 34 "verified true with artifact null and a gap sentence" '.steps[1] |= (.artifact = null | .gap = "screencap left an empty file")' "rm $S2"
run 35 "a missing step whose gap is an empty string" '.steps[1] |= (.artifact = null | .verified = false | .gap = "")' "rm $S2"
run 36 "video null with a videoGap that is an empty string" '.video = null | .videoGap = ""' "rm -r video"
run 37 "verified true with artifact false" '.steps[1].artifact = false' "rm $S2"
run 38 "verified true with artifact a number" '.steps[1].artifact = 7' "rm $S2"
run 39 "verified given as the string \"true\"" '.steps[1].verified = "true"'
run 40 "a named still that is a directory, nothing declared device-only" 'del(.deviceOnly)' "rm $S2; mkdir $S2; echo x > $S2/inner"
run 41 "an empty steps list, the stills removed, nothing declared device-only" '.steps = [] | del(.deviceOnly)' "rm -r screenshots"
run 42 "videoGap set to null beside a video path" '.videoGap = null'
run 43 "verified true on a step with no artifact key at all" '.steps[1] |= del(.artifact)' "rm $S2"
run 44 "a step with no verified key and no gap" '.steps[1] |= del(.verified)'
echo "######## added for check 1 testing -f and -s (cases 01 to 44 are v2's, unchanged)"
run 45 "the named recording is a directory holding a file, nothing declared device-only" 'del(.deviceOnly)' "rm video/flow.mp4; mkdir video/flow.mp4; echo x > video/flow.mp4/inner"
run 46 "a named still that is an empty directory, nothing declared device-only" 'del(.deviceOnly)' "rm $S2; mkdir $S2"
run 47 "a named still that is an empty file, nothing declared device-only" 'del(.deviceOnly)' ": > $S2"
run 48 "a named still that is a symbolic link to a real PNG kept in video/, nothing declared device-only" 'del(.deviceOnly)' "mv $S2 video/kept.png; ln -s ../video/kept.png $S2"
run 49 "a named still that is a symbolic link to nothing, nothing declared device-only" 'del(.deviceOnly)' "rm $S2; ln -s ../video/absent.png $S2"
run 50 "a named still that is a symbolic link to a directory, nothing declared device-only" 'del(.deviceOnly)' "rm $S2; ln -s ../video $S2"
run 51 "a named still that is a symbolic link to an empty file, nothing declared device-only" 'del(.deviceOnly)' "rm $S2; : > video/empty; ln -s ../video/empty $S2"
run 52 "a named still that is a named pipe, nothing declared device-only" 'del(.deviceOnly)' "rm $S2; mkfifo $S2"
run 53 "step 2 declared missing, a directory left at its old path, nothing declared device-only" \
  'del(.deviceOnly) | .steps[1] |= (.artifact = null | .verified = false | .gap = "screencap left an empty file")' "rm $S2; mkdir $S2"
run 54 "step 2 declared missing and its file removed, nothing declared device-only" \
  'del(.deviceOnly) | .steps[1] |= (.artifact = null | .verified = false | .gap = "screencap left an empty file")' "rm $S2"
run 55 "both named stills and the named recording are directories, nothing declared device-only" 'del(.deviceOnly)' "rm $S1 $S2 video/flow.mp4; mkdir $S1 $S2 video/flow.mp4"
run 56 "the screenshots directory itself named as a step's artifact, nothing declared device-only" 'del(.deviceOnly) | .steps[1].artifact = "screenshots"'
echo "== the block run under sh ($(basename "$(readlink -f /bin/sh)")) gave the same output as under bash in $same_sh of $cases cases"
echo "== $cases cases run"
} 2>&1 | redact
