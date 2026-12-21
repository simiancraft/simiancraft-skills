---
name: android-emulator-triage
description: >-
  Diagnose a failure when building, running, or driving an app on the Android
  emulator. A living catalog organized by layer: build failures (Gradle, the
  JavaScript bundle step, EAS, a refused install), runtime failures split into
  app-native (uncaught exception, native crash, ANR, the system's crash dialogs)
  and Expo / React Native (an uncaught JavaScript error in release and in debug, a
  missing native module, a bundle that did not load, a blocked JavaScript thread),
  and Maestro automation failures that all read "element not found". Each entry
  gives the observation that sets it apart, the log that holds the cause, and the
  next check. Includes logcat scoped to one reproduction by time, process, and
  buffer, and a rehearsal that tells a runtime crash from a failed selector. The
  diagnostic companion to android-emulator-harness and expo-android-emulator; it
  changes neither one's steps or gates. Project-agnostic. Use for "the Android
  build failed", "the app crashed on the emulator", "the Maestro flow cannot find
  the element", "is this a crash or a bad selector", or "which logcat lines
  matter".
status: complete
sources:
  - "Installed tool output: adb logcat --help, adb shell am help, adb help, maestro --help and maestro test --help, and ./gradlew output; each reference file carries the per-command provenance"
  - "One walk on emulator 37.3.10 (API 34 google_apis x86_64, booted headless) with adb 37.0.3, Maestro 2.14.0, Gradle 9.4.1 under JDK 17, and one sample app (Expo SDK 58.1.4, React Native 0.88.2) built debug and release; every failure read there was induced on purpose, and each reference says how"
  - "A second, shorter walk on the same emulator version, image, and Maestro version for the pid and liveness reads; references/logging.md says what it covered"
  - https://developer.android.com/tools/logcat
  - https://developer.android.com/topic/performance/vitals/crash
---

# Android Emulator Triage (living failure catalog)

Classify first (which layer failed), then read that layer's log, then act. This skill
diagnoses; it does not replace the steps or the gates of **android-emulator-harness**,
and most fixes live there or in **expo-android-emulator**. What it adds is the
observation that tells two look-alike failures apart, and the log that holds the cause.

## Before anything

The variable block from **android-emulator-harness** `references/prerequisites.md`
(`$ADB`, `$MAESTRO`), and a booted emulator for everything past the build layer. With
more than one device attached, every `adb` call takes `-s <serial>` and every Maestro
call takes `--device <serial>` before its command. Examples use `com.example.app`;
read your own package from the APK or the device.

## Route by symptom

- **No new build reaches the emulator** (Gradle stopped, the JavaScript bundle step
  failed, an EAS build failed, or `adb install` printed `Failure [`): a **build
  failure** -> `references/build-failures.md`.
- **It launches, then vanishes, freezes, or shows an error**: a **runtime failure** ->
  `references/runtime-failures.md`, split into app-native and Expo / React Native
  because the logs and the fixes differ.
- **It runs, and a Maestro step fails or does nothing**: an **automation failure** ->
  `references/automation-failures.md`. Its first step is to prove this is not the
  layer above.
- **The emulator itself will not boot, or `adb devices` does not list it**: not a
  layer of this catalog; **android-emulator-harness** `references/prerequisites.md`
  and `references/lifecycle.md`.

One failure per layer, from symptom to evidence to next check:

| Layer | Symptom | The evidence | Next check |
|---|---|---|---|
| Build | `./gradlew assembleDebug` exits 1 | `e: file:///...MainActivity.kt:62:25 ...` next to `> Task :app:compileDebugKotlin FAILED` (the line above it in one build, the line below in another) | `grep -n "^e: " build.log` |
| Runtime | the app is gone after a tap | `FATAL EXCEPTION` and `Process: <your package>` in the crash buffer since the tap | the first frame of your code under it |
| Automation | `Element not found: Id matching regex: ...` | no crash line in the flow's device log, the app's process and activity still there afterward; the saved hierarchy has no such `resource-id` | read the current id from the hierarchy |

## Read the logs first

Every layer has a log that names the cause, and none of them is a screenshot.
`references/logging.md` is the cross-cutting tool, indexed by layer: Gradle's console
output, logcat bounded to one reproduction, the crash buffer, the Metro log, Maestro's
debug folder, and the bug report that carries ANR traces and tombstones.

The read most worth learning is the scoped one. Take the device's time before the
reproduction, then read only what came after:

```bash
T0="$("$ADB" shell "date '+%m-%d %H:%M:%S.000'")"
# ... reproduce ...
"$ADB" logcat -b crash -d -t "$T0"     # output: whose crash, and why
# no output: no crash record in the retained window since T0; not yet a live app
```

A record in that read is what separates a runtime crash from a failed selector, which
Maestro reports in the same words; `references/logging.md` has a rehearsal that shows
it on the Settings app. An empty read says only that the retained window holds no
matching record. Read the package's pid and the foreground activity after the
reproduction before concluding the app survived and turning to the selector
(`references/logging.md`, "An empty read is not a live app").

## Rules

- Identify the layer before changing anything. A selector fix does not cure a crash,
  and a rebuild does not cure a selector.
- Pull the log before forming a hypothesis. A screenshot of a missing screen fits a
  crash, a hang, an overlay, and a wrong selector equally well.
- Bound every logcat read to the reproduction. An unbounded read answers for the whole
  history of the device.
- Match `FATAL EXCEPTION`, `Fatal signal`, and `ANR in`, not the first alone: a native
  crash writes no `FATAL EXCEPTION`, and an ANR is not in the crash buffer.
- A live process and the right foreground activity do not rule out a crash; the
  system's crash dialog keeps both.
- An empty crash read does not rule a crash out either. It means no matching record in
  the retained window; the package's pid and the foreground activity, read after the
  reproduction, say whether the app is still there.
- Read the log before clearing a dialog or restarting the app, and remember that a
  Maestro run clears the device log when it starts.
- The line texts, tags, and timings here were read from the versions in the `sources:`
  blocks. Re-read them on yours before writing a check against them.
- Every technical claim here and in the references rests on output of the installed
  tools or on the official documentation of the tool's maker, and each file says which.
  Another skill or a write-up of somebody's setup is never a source.

## Out of scope

- Booting, installing, driving, and the pass or fail gate: **android-emulator-harness**.
  This skill reads the same logcat the gate does; it does not redefine the gate.
- Launch kinds, Metro, launch links, and clearing each Expo or React Native prompt:
  **expo-android-emulator**. This skill recognizes those screens and routes to them.
- What each developer-menu item and React Native DevTools panel shows:
  **expo-developer-tools**.
- What makes an element addressable: **mobile-accessibility**.
- The camera specialization and its own gotchas: **android-emulator-mask-testing**.
- The same catalog for iOS: **ios-simulator-triage**.

## Where to go

- `references/build-failures.md`: reading a failed Gradle build, the SDK location, a
  compile error, the JavaScript bundle step, the JDK, a missing `android/` directory,
  EAS, and a refused install.
- `references/runtime-failures.md`: four reads that classify a runtime failure, then
  each app-native and Expo / React Native failure with its lines and next check.
- `references/automation-failures.md`: Maestro's failure lines, and the causes in the
  order to rule them out.
- `references/logging.md`: scoping logcat to one reproduction, who writes which line,
  the crash-or-selector rehearsal, and where every other log lives.
