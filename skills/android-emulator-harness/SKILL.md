---
name: android-emulator-harness
description: >-
  Bring up an Android app in a headless emulator on Linux/WSL and drive it for
  automated integration testing, the Android analog of Playwright for web.
  Boots an AVD under KVM, installs an APK (standalone or dev-client+Metro), drives
  the UI with Maestro (resilient tap-by-label/wait/assert), and gates on logcat +
  screenshots that come back for inspection. Use for ANY Android/Expo/React-Native
  project (not just one app) when the task is "run the app on an emulator", "drive
  the Android UI", "smoke-test a screen", "reproduce a tap-and-crash", "automate an
  Android flow", or "set up Android UI testing". Project-agnostic base; layer a
  domain skill on top for specialized inputs (see android-emulator-mask-testing for
  camera/segmentation). Validated on Linux/WSL with KVM, Maestro 2.x, and JDK 17.
sources:
  - "Installed tool output: emulator -help and -help-<option>, avdmanager, sdkmanager, adb help, and maestro --help; each reference file carries the per-command provenance"
  - https://developer.android.com/studio/run/emulator-commandline
---

# Android Emulator Harness (headless, WSL/Linux, Maestro-driven)

Specializations (e.g. camera/mask) sit ON TOP of this kernel and override only the
parts they must.

> **Runtime/package manager.** Examples use `bun`/`bunx`; substitute your own
> runner (`npm`/`npx`, `pnpm`/`pnpm dlx`, or `yarn`) wherever they appear. The
> Android tooling itself (`adb`, `emulator`, Maestro, the JDK) is unaffected.

## Before anything

Resolve the binaries and run the checks: `references/prerequisites.md`. In short, a
Linux/WSL host where `emulator -accel-check` reports KVM usable, the Android SDK
(`emulator`, `adb`, `sdkmanager`, `avdmanager`), a JDK 17 or newer that the launchers
resolve, and Maestro. Its shell block defines `$SDK`, `$EMU`, `$ADB`, `$SDKMGR`,
`$AVDMGR`, and `$MAESTRO`; every command in this skill and its references assumes that
block has run in the current shell.

## The loop

1. **Create an AVD**, one-time (`references/lifecycle.md`): choose the system image,
   `sdkmanager` it, `avdmanager create avd`.
2. **Boot it headless under KVM and wait for readiness** (`references/lifecycle.md`):
   `emulator -no-window`, then gate on `sys.boot_completed`, never on a fixed sleep.
3. **Acquire, install, and launch the app** (section 3 below): a Gradle or EAS APK,
   `adb install`, then the launch-type fork.
4. **Drive the UI with Maestro** (section 4 below): select by `testID` or text, wait, assert.
5. **Assert** (section 5 below): the logcat hard gate, then a screenshot you read.
6. **Tear down** (`references/lifecycle.md`): `adb -s <serial> emu kill`, targeted at one
   emulator.

**The emulator's own chrome** (`references/emulator-ui.md`): the toolbar and the Extended
controls window belong to the host window, not to the Android display, and `-no-window`
removes them. For each toolbar button and Extended controls panel it lists, that file
gives the `adb` or console command that stands in, or says that nothing does. It does not
trace the Wear OS toolbar buttons, or every control inside a panel.

**Proof of a driven flow** is the companion skill **android-emulator-flow-evidence**: one
checked screenshot per step (taken with step 5's screenshot command), a recording made
with `adb shell screenrecord`, and a manifest tying each step to its artifact and naming
every gap, plus what emulator evidence cannot establish.

## 3. Acquire + launch the app

Get an APK, install it, and bring it to the foreground: `references/apk.md`. In short,
the APK comes from a local Gradle build (`./gradlew assembleDebug`) or an EAS artifact
(`eas build:download` to fetch, `eas build:run` to fetch and install); pin down which
build it is BEFORE diagnosing, since a stale binary vs fresh JS is a common false bug;
then read the package name with `aapt2`, `adb install -r -g` it (`-g` grants runtime
permissions up front), dispatch the launcher intent, and read the landing activity.

**Launch-type fork (check the landing activity):**
`$ADB shell dumpsys activity activities | grep topResumedActivity`
- `.MainActivity` → standalone, JS embedded. Done.
- `…DevLauncherActivity` → an Expo **dev** build; needs Metro. Start it
  (`bunx expo start` in the app dir), `adb reverse tcp:8081 tcp:8081`, then open the
  dev-client launch URL. The URL is your app's own custom scheme with the
  `expo-development-client` host (not literally `expo-development-client://`, and not a
  bare Metro URL):
  `adb shell am start -a android.intent.action.VIEW -d "<your-app-scheme>://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081"`
  (with `adb reverse` in place use `localhost`; without it, url-encode `http://10.0.2.2:8081`).
  Prefer a **preview/standalone** build for unattended runs to avoid this entirely.

**The dev menu.** Open the React Native / Expo developer menu with
`adb shell input keyevent 82` (or `Cmd+M` / `Ctrl+M`); it exposes the performance monitor, the
element inspector, and Open DevTools. The menu and React Native DevTools are identical to iOS; see
**expo-developer-tools** for what each item and panel does and how to read it.

**Auth/login.** Many apps gate the first screen behind login. The first flow must
authenticate from env or an out-of-repo secrets file (NEVER hardcode). Pass secrets to
Maestro with `--env KEY=VALUE` (or an env file) and read them in the flow as `${KEY}`;
drive the login like any other screen and keep creds outside the repo.

## 4. Drive the UI with Maestro (preferred)

Maestro (`$MAESTRO`, i.e. `~/.maestro/bin/maestro`) is the resilient driver: selects
by text/id, waits for elements, retries, screenshots; it is app-agnostic and tests the
final bundled binary (no Detox/Appium npm shim inside the app). Install once:
`curl -Ls "https://get.maestro.mobile.dev" | bash`.

**Selector best practice for React Native: `testID`.** A `testID` prop on a component
is what Maestro matches via `id:`, and it's stable across copy changes, localization,
and re-layout, unlike visible text. Add `testID="preview"` in the app, select with
`{ id: "preview" }`. Visible-text taps (`tapOn: "Dark Office"`) are fine for quick
smoke flows but brittle as a contract. If you can edit the app, prefer `testID`.

A flow is YAML (`appId` header, then steps):

```yaml
# flows/smoke.yaml
appId: com.example.app
---
- launchApp
- assertVisible: "Sign in"          # or your first screen
- tapOn: { id: "preview-toggle" }    # by testID, stable
- tapOn: "Dark Office"               # by visible label, quick but brittle
- assertVisible: { id: "preview" }   # waits, retries
- takeScreenshot: dark-office
```

Run it (Maestro auto-targets the connected adb device):

```bash
$MAESTRO test flows/smoke.yaml --format junit --output /tmp/maestro-report.xml
ls ~/.maestro/tests/*/   # screenshots land here
```

**Finding selectors:** `$MAESTRO hierarchy` prints the live view tree (text + resolved
ids); use it to discover what to tap before writing the flow. `$MAESTRO studio` is the
interactive picker. Both beat guessing.

**Driving a slider (Android `SeekBar`).** RN sliders back onto a native
`android.widget.SeekBar`, which `tapOn` selects but can't set a value. Three steps:

1. **Find the track.** Parse the SeekBar's own `"bounds"` from `$MAESTRO hierarchy`
   (the `"bounds"` that immediately precedes `"class" : "android.widget.SeekBar"`).
   Tapping the slider's label y can miss the track and just scroll the parent; use the
   widget's own bounds, not the label's.
2. **Drive the track-center y.** `adb shell input swipe <x_from> <y> <x_to> <y> 500`
   (or `input tap <x> <y>`), with `x = x0 + value*(x1-x0)` across the track bounds.
3. **Verify.** Read the value text back and confirm it changed; **re-fetch y after any
   scroll** (it drifts). If a long vertical swipe lands as a tap on a selectable
   control, re-check that earlier selections survived.

**Expo Go caveat:** you cannot `launchApp` a custom `appId` in Expo Go; use
`openLink: exp://10.0.2.2:8081` instead (the host-loopback alias from inside the
emulator; `127.0.0.1` only reaches host Metro after `adb reverse tcp:8081 tcp:8081`).
A preview/standalone or dev build takes plain `launchApp`.

Last-resort fallback when Maestro genuinely can't see a custom-rendered (e.g. GL)
element: `uiautomator dump` + parse bounds + `adb shell input tap <cx> <cy>`.
Brittle; use only when `hierarchy` shows nothing tappable.

## 5. Assert

- **HARD (gate the run), logcat:** clear before the action (`adb logcat -c`), act,
  then `adb logcat -d | grep -iE "FATAL EXCEPTION|ANR in|refcount < 1|UnsatisfiedLink|<your app's error tags>"`
  must be empty. Also assert expected init lines ARE present.
- **SOFT (agent eyeballs), screenshot:** `adb exec-out screencap -p > shot.png`, then
  Read it. Don't pixel-diff animated/GPU content; judge structurally + by eye.
- Keep a per-check artifact bundle (screenshot + logcat slice + pass/fail).

## What the emulator CAN and CANNOT validate

- **CAN:** no-crash / no-ANR, navigation + layout + UI wiring, form/login flows,
  effect/feature toggles, deterministic logic.
- **CANNOT (well):** real performance/FPS (software GLES under KVM is not
  representative), real camera/mic/sensor fidelity, GPU-compute features without the
  specialized GPU override, true network/real-time quality. Those stay device passes.

## Specializations that layer on this base

- **android-emulator-mask-testing**: get a real person in the camera so
  MediaPipe/ML Kit segmentation runs (32-bit x86 + `-gpu swangle_indirect` +
  `imagefile:` camera feed). Overrides the AVD image and the boot/camera command in
  `references/lifecycle.md`, and adds mask assertions.
- (future) audio/voice (LiveKit): mic injection + real-time connectivity; its own
  empirical gotcha-hunt, same shape.

## Source-of-truth priority

Verified local command output on the INSTALLED tooling (`-help-*`,
`dumpsys SurfaceFlinger`, logcat, screenshots) OUTRANKS docs, which describe
whatever version Google currently ships. Re-check on each new machine.

Every technical claim in this skill and its references rests on one of those two: output
of the installed tool, or the official documentation of the tool's maker. Each reference
file lists its own in a `sources:` block. Another skill or a write-up of somebody's setup
is never a source.
