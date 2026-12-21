#!/usr/bin/env bash
# Walks skills/android-emulator-flow-evidence, as written at the checkout's HEAD, around a
# two-step flow on one booted emulator, and leaves a flow-evidence bundle.
#
#   00294-2026-12-21-flow-walk.sh <checkout> <port> <work dir>
#
# The flow is project-agnostic: step 1 opens the Settings app, step 2 taps "Network & internet".
# Every fenced block is cut from the file at HEAD with awk and run as written, with these
# declared changes and no others:
#   - the example flow name "sign-in" becomes "open-network-settings";
#   - the example still names "01-launch.png" becomes this flow's own NN-label names;
#   - the comment line "# ... drive the flow ..." in the recipe is replaced by the drive;
#   - "exit 1" in the recipe becomes "return 1", since the block is sourced.
# $ADB and $MAESTRO are one-line wrappers that add this emulator's serial.
set -u
CHECKOUT=$1; PORT=$2; WORK=$3
SCRATCH=${SCRATCH:-/tmp/proof-232}
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
FLOW=open-network-settings
mkdir -p "$WORK" && cd "$WORK" || exit 2
[ -z "$(ls -A .)" ] || { echo "work directory is not empty"; exit 2; }

{
echo "== flow walk; head $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "== paths printed as <checkout>, <scratch>, and <home>; carriage returns from adb stripped"
echo "== host: $("$HOME/Android/Sdk/emulator/emulator" -version 2>/dev/null | head -1)"
echo "== host: $("$HOME/Android/Sdk/platform-tools/adb" version | head -1); $(ffmpeg -version | head -1 | cut -d' ' -f1-3); $(jq --version); Maestro $("$HOME/.maestro/bin/maestro" --version 2>/dev/null | tail -1)"
echo "== emulators attached to adb besides this one: $("$HOME/Android/Sdk/platform-tools/adb" devices | grep -c "^emulator-" | awk '{print $1-1}') (other work on this host; never addressed)"
echo
echo "---- 1. readiness (android-emulator-harness references/lifecycle.md, 'Wait for readiness')"
block "$HARNESS/references/lifecycle.md" '^## Wait for readiness' > readiness.sh
cat readiness.sh | sed 's/^/    | /'
. ./readiness.sh
r $ADB shell getprop sys.boot_completed
r $ADB shell getprop ro.build.version.sdk
r $ADB shell getprop ro.product.cpu.abi
r $ADB shell getprop ro.boot.qemu.avd_name
echo "boots of this AVD so far: $(grep -c 'boot completed\|Boot completed' "$SCRATCH/emu-$PORT.log" 2>/dev/null) per the emulator log; uptime $($ADB shell cat /proc/uptime | cut -d' ' -f1) s"
echo
echo "---- 2. the recorder's own help (video.md, first block)"
block "$REF/video.md" '^# Video evidence' | sed 's/^/    | /'
r $ADB shell screenrecord --help
echo
echo "---- 3. the drive (two steps; each still is taken after the Maestro assertion for its state)"
cat > step1.yaml <<'Y'
appId: com.android.settings
---
- launchApp
- assertVisible: "Network & internet"
Y
cat > step2.yaml <<'Y'
appId: com.android.settings
---
- tapOn: "Network & internet"
- assertVisible: "Airplane mode"
Y
cat > drive.sh <<EOF
t0=\$(now)
\$MAESTRO test step1.yaml > maestro-1.log 2>&1; echo "[maestro step 1 exit \$?]"
mkdir -p $FLOW/screenshots
\$ADB exec-out screencap -p > $FLOW/screenshots/01-settings.png
\$MAESTRO test step2.yaml > maestro-2.log 2>&1; echo "[maestro step 2 exit \$?]"
\$ADB exec-out screencap -p > $FLOW/screenshots/02-network-and-internet.png
echo "[the drive took \$(( \$(now) - t0 )) ms]"
EOF
sed 's/^/    | /' step1.yaml step2.yaml drive.sh
echo "the two capture lines are the block under 'Capture with the harness's screenshot step' in screenshots.md:"
block "$REF/screenshots.md" '^## Capture with the harness' | sed 's/^/    | /'
echo
echo "---- 4. 'Start, drive, stop, pull' (video.md), as written with the declared changes"
block "$REF/video.md" '^## Start, drive, stop, pull' > recipe.raw
sed -e "s/sign-in/$FLOW/g" -e 's/exit 1; }/return 1; }/' -e 's|^# \.\.\. drive the flow.*$|. ./drive.sh|' recipe.raw > recipe.sh
diff recipe.raw recipe.sh | sed 's/^/    diff | /'
sed 's/^/    | /' recipe.sh
t_start=$(now)
. ./recipe.sh
echo "[recipe ended with status $?; it ran $(( $(now) - t_start )) ms from the recorder's start to the end of the pull]"
echo "rec.log (the recorder's --verbose output):"
sed 's/^/    > /' rec.log
r $ADB shell ls -l /sdcard/flow.mp4
r $ADB shell pidof screenrecord
echo
echo "---- 5. 'Check the file is an image before you look at it' (screenshots.md), for each still"
block "$REF/screenshots.md" '^## Check the file is an image' > still.raw
for f in 01-settings.png 02-network-and-internet.png; do
  sed -e "s/sign-in/$FLOW/g" -e "s/01-launch.png/$f/g" still.raw | grep -v '^#' > still.sh
  sed 's/^/    | /' still.sh; bash ./still.sh; echo "[exit $?]"
done
echo "the comment line in the block: $(grep '^#' still.raw)"
echo
echo "---- 6. 'Check the pulled file decodes' (video.md): the decode check, then the frame sheet"
block "$REF/video.md" '^## Check the pulled file decodes' 1 | sed "s/sign-in/$FLOW/g" > decode.sh
block "$REF/video.md" '^## Check the pulled file decodes' 2 | sed "s/sign-in/$FLOW/g" > sheet.sh
sed 's/^/    | /' decode.sh; bash ./decode.sh; echo "[exit $?]"
sed 's/^/    | /' sheet.sh; bash ./sheet.sh; echo "[exit $?]"
r file sheet.png
echo "also read, beyond the documented check:"
printf 'streams: %s\n' "$(ffprobe -v error -show_entries stream=codec_type -of csv=p=0 "$FLOW/video/flow.mp4" | tr '\n' ' ')"
printf 'container: %s\n' "$(ffprobe -v error -show_entries format=format_name,duration,size -of default=nw=1 "$FLOW/video/flow.mp4" | tr '\n' ' ')"
r file "$FLOW/video/flow.mp4"
echo
echo "---- 7. the device fields (flow-manifest.md, 'The fields')"
r $ADB get-serialno
r $ADB emu avd name
r $ADB shell getprop ro.build.version.sdk
serial=$($ADB get-serialno | tr -d '\r'); avd=$($ADB emu avd name | head -1 | tr -d '\r'); sdk=$($ADB shell getprop ro.build.version.sdk | tr -d '\r')
echo
echo "---- 8. the manifest, written before anybody has opened a still (the 'Captured, not proven' state)"
jq -n --arg flow "$FLOW" --arg serial "$serial" --arg avd "$avd" --argjson sdk "$sdk" '{
  flow: $flow,
  device: { serial: $serial, avd: $avd, sdk: $sdk },
  steps: [
    { index: 1, action: "launch the Settings app", artifact: "screenshots/01-settings.png",
      expected: "the Settings home list with a Network & internet row", verified: false,
      gap: "captured; nobody has opened the image yet" },
    { index: 2, action: "tap Network & internet", artifact: "screenshots/02-network-and-internet.png",
      expected: "the Network & internet screen with an Airplane mode row", verified: false,
      gap: "captured; nobody has opened the image yet" }
  ],
  video: "video/flow.mp4",
  deviceOnly: ["the real carrier and Wi-Fi state behind the rows on the Network & internet screen"]
}' > "$FLOW/manifest.json"
cat "$FLOW/manifest.json"
echo
echo "---- 9. 'Check the bundle against its manifest' (flow-manifest.md), as written"
block "$REF/flow-manifest.md" '^## Check the bundle against its manifest' | sed "s/^cd sign-in$/cd $FLOW/" > check.sh
sed 's/^/    | /' check.sh
echo "output:"
( . ./check.sh ) 2>&1 | sed 's/^/    > /'
echo "[end of output]"
echo
echo "---- 10. the bundle"
( cd "$FLOW" && find . -type f | sort | while read -r f; do printf '%s  %s bytes  sha256 %s\n' "$f" "$(stat -c %s "$f")" "$(sha256sum "$f" | cut -c1-64)"; done )
echo "working files left outside the bundle: $(ls | grep -v "^$FLOW$" | tr '\n' ' ')"
echo "maestro-1.log tail: $(tail -3 maestro-1.log | tr '\n' ' ')"
echo "maestro-2.log tail: $(tail -3 maestro-2.log | tr '\n' ' ')"
} 2>&1 | redact
