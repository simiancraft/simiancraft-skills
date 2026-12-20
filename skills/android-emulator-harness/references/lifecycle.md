---
title: AVD lifecycle
summary: choose a system image, create an AVD, boot it headless under KVM, wait for readiness, and tear it down, through sdkmanager, avdmanager, emulator, and adb
status: complete
sources:
  - "emulator -help, -help-gpu, -help-accel, -help-port, and -help-no-snapshot (ship with the installed emulator; primary source for the boot flags)"
  - "avdmanager create avd, delete avd, and list device usage text; sdkmanager --list_installed"
  - "adb help (wait-for-device, -s SERIAL, emu COMMAND); adb shell getprop, settings, and dumpsys output on a booted emulator"
  - https://developer.android.com/studio/run/emulator-commandline
  - https://developer.android.com/studio/run/emulator-acceleration (image ABI per host CPU, GPU mode names and their deprecations)
  - https://developer.android.com/tools/avdmanager
  - https://developer.android.com/tools/adb (the emulator-<port> serial; the device state does not imply a finished boot)
  - https://developer.android.com/studio/run/emulator-console (kill)
  - https://developer.android.com/training/testing/espresso/setup (turning off the three animation scales)
---

# AVD lifecycle

Reference for **android-emulator-harness**. Every command uses the variables from the
block in `prerequisites.md` (`$SDKMGR`, `$AVDMGR`, `$EMU`, `$ADB`); run that block first.
The tools' own help is the authority (`"$EMU" -help`, `"$EMU" -help-<option>`,
`"$AVDMGR" create avd`, `"$ADB" help`); it ships with the SDK you have, so re-run it to
confirm anything below.

## Choose an image

Default to **x86_64** on an x86_64 host: VM acceleration needs an image whose ABI matches
the host CPU. Use 32-bit `x86` ONLY when a required native lib lacks an x86_64 variant
(see **android-emulator-mask-testing**, which overrides the image for that reason).

## Create an AVD (one-time)

```bash
yes | "$SDKMGR" "system-images;android-34;google_apis;x86_64" "platforms;android-34"
# the -d id must exist in this SDK's catalog: "$AVDMGR" list device -c
echo no | "$AVDMGR" create avd -n harness -k "system-images;android-34;google_apis;x86_64" -d pixel_6 --force
```

`"$EMU" -list-avds` lists what exists. `--force` overwrites an AVD of the same name.

## Boot headless under KVM

```bash
sg kvm -c "nohup $EMU -avd harness \
  -no-window -no-audio -no-boot-anim -no-snapshot \
  -gpu swiftshader_indirect \
  -accel on -port 5554 > /tmp/emulator.log 2>&1 &"
```

- **The `sg kvm -c` wrapper** runs the emulator with the `kvm` group without a relogin.
  If `sg` is missing or the shell already has the group, see "KVM access" in
  `prerequisites.md` for the three substitutes.
- **`-accel on`** forces acceleration; the emulator refuses to start instead of running
  unaccelerated.
- **`-port 5554`** fixes the console port, and so the adb serial: `emulator-5554`. The
  port must be an even number from 5554 to 5584, and the next odd port is reserved for
  adb. Pick another pair when 5554 is taken, and pass `-s emulator-<port>` to every `adb`
  call when more than one device is attached.
- **`-gpu swiftshader_indirect`** selects the software renderer, so the boot does not
  depend on a host GPU; that is fine for UI and logic. It reports OpenGL ES 3.0
  (`$ADB shell dumpsys SurfaceFlinger | grep -m1 "GLES:"`). Mode names change between
  emulator versions: the Android documentation marks `swiftshader_indirect` deprecated as
  of emulator 36.4.9, and `"$EMU" -help-gpu` on emulator 37 lists `swiftshader` instead
  (37.3.10 accepts both and selects the same renderer). Use the name your `-help-gpu`
  lists. A workload that needs more than this renderer offers (GPU compute, e.g.
  MediaPipe) needs the `swangle` override, which **android-emulator-mask-testing** covers.
- **`-no-snapshot`** performs a full boot and saves nothing on exit.

## Wait for readiness

`adb` reports the `device` state while Android is still booting, so `wait-for-device`
alone is not a readiness signal. Gate on the `sys.boot_completed` property:

```bash
$ADB wait-for-device
for i in $(seq 1 48); do
  [ "$($ADB shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && break; sleep 5
done
$ADB shell settings put global window_animation_scale 0   # determinism: kill animations
$ADB shell settings put global transition_animation_scale 0
$ADB shell settings put global animator_duration_scale 0
```

The loop gives up silently after 48 tries (four minutes); confirm the property reads `1`
before going on, and read `/tmp/emulator.log` if it does not.

Snapshot the warmed device once for fast restarts: launch without `-no-snapshot`,
let it boot, then future runs reuse the snapshot instead of cold-booting.

## Teardown

```bash
$ADB -s emulator-5554 emu kill
```

The serial targets one emulator, so other devices stay up. Confirm it is gone:
`$ADB devices` no longer lists the serial. For an AVD that should not outlive the run,
delete it after the emulator exits: `"$AVDMGR" delete avd -n harness`.

## See also

- `prerequisites.md`: the variable block, the KVM and JDK checks, and the `sg` substitutes.
- **android-emulator-mask-testing**: the camera specialization; it overrides the image
  (32-bit `x86`), the boot command (`-gpu swangle_indirect` plus a camera feed), and adds
  its own teardown note.
