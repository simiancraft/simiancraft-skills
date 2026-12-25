---
name: expo-android-emulator
description: >-
  Launch an Expo / React Native app on the Android emulator and get it to a screen
  you can drive. Tell a standalone build, a debug build that expects Metro, a
  development build (dev client), and Expo Go apart from what the APK and the device
  report; serve Metro and reach it from the emulator (`10.0.2.2`, or `adb reverse`);
  open a development build with a launch link on the app's own scheme; wait for the
  bundle; and clear the prompts these launches raise: the developer-menu onboarding,
  the menu that opens at launch, the tools button, LogBox, the "Unable to load script"
  red screen, and the "Open with" chooser. Sits ON TOP of android-emulator-harness.
  Project-agnostic; reads package, scheme, and port from the build and the dev server.
  Use for "run my Expo app on the Android emulator", "connect a dev client to Metro",
  "open the project in Expo Go on Android", or "the app is stuck on the dev launcher".
status: complete
sources:
  - https://docs.expo.dev/develop/development-builds/introduction/ (what a development build is; expo-dev-client)
  - https://docs.expo.dev/more/expo-cli/ (npx expo start, the launch target, the open endpoint, CI, EXPO_NO_DEV_MENU)
  - "Output of the installed tools on one walk: Expo SDK 58.1.4 (Expo CLI 58.1.26, expo-dev-client 58.0.23, React Native 0.88.2), Expo Go 58.0.7 and 59.0.2, Maestro 2.14.0, adb 37.0.3, and emulator 37.3.10 booted headless on an API 34 google_apis x86_64 image"
  - "the reference files below carry the per-command provenance (Expo, React Native, Android, and Maestro documentation, and which output was observed)"
---

# Expo on the Android Emulator (layer on top of android-emulator-harness)

Everything here is Expo / React Native **launch** behavior, not the emulator itself.
**android-emulator-harness** boots the AVD, gets an APK onto it, drives it with Maestro,
and gates on logcat and screenshots. This skill picks up where that install step hands
off, at the landing activity: it decides what kind of launch you are looking at and what
that launch needs before the first tap can mean anything.

## Before anything

A booted emulator and the variable block from **android-emulator-harness**
`references/prerequisites.md` (`$ADB`, `$SDK`, `$MAESTRO`); the APK reads here also use
`$AAPT2` from the harness `references/apk.md`. With more than one device attached, every
adb command takes `-s <serial>`. Examples run the Expo CLI through `bunx`; the harness
note on substituting your own runner applies.

Nothing here hardcodes a project's nouns. `<package>`, `<scheme>`, and `<port>` are read
from the APK, the device, or the dev server, and each file says how.

## The loop

1. **Name the launch kind** (`references/launch-kinds.md`): standalone, a debug build
   that expects Metro, a development build, or Expo Go. Read it from the APK before the
   install and from the foreground activity after the launch; the app's own launcher
   activity in front does not settle it.
2. **Give that kind what it needs.** A standalone build needs nothing more. A development
   build needs Metro serving, a route from the emulator to it, and a launch link on the
   app's own scheme (`references/development-builds.md`). A project in Expo Go is opened
   by an `exp://` link inside Expo Go's own package (`references/expo-go.md`).
3. **Wait for the bundle, not for the activity.** The app's activity is resumed before
   the JavaScript arrives. Gate on Metro's `Bundled` line
   (`references/development-builds.md`, "Readiness"). Do not wait on a selector from
   the app yet: the onboarding and the developer menu hide the app's nodes while they
   are up, and that wait would never end.
4. **Check what is in the way, clear it, then assert the first screen**
   (`references/known-prompts.md`): onboarding, the developer menu, the tools button,
   LogBox, an error activity, or a system chooser. Whether the onboarding or the menu is
   up depends on what the build has already shown, so look for each in the hierarchy
   before dismissing it, and clear it by text, not by coordinates. Only then gate on a
   selector from the app's own first screen.
5. **Drive it.** Driving, selectors, and the assertion gates are
   **android-emulator-harness**; what makes the app addressable is
   **mobile-accessibility**.

## Rules

- Classify before acting. A launch that needs Metro and has none looks like an app bug
  from a screenshot; the activity read and the hierarchy tell the two apart.
- Quote a launch link for the device's shell as well as the host's. An unquoted `&` cuts
  the link, and `am start` still reports `Status: ok`.
- Never drive a bundling app. A tap sent before the first screen exists lands on
  nothing.
- Never dismiss blind. A Back key sent with no menu open leaves the app, and a tap on
  `Close` with no menu open fails the flow.
- Prefer a standalone (preview or release) build for unattended runs; it needs no dev
  server and raises none of the developer prompts. Use a development build when the run
  needs the developer tools or fresh JavaScript.
- Label strings and activity names here were read from the versions in the `sources:`
  block. Re-read the hierarchy on yours before writing a selector against them.
- Every technical claim here and in the references rests on output of the installed
  tools or on the official documentation of the tool's maker. Another skill or a
  write-up of somebody's setup is never a source.

## Out of scope

- The emulator, AVDs, getting and installing an APK, Maestro driving, and the logcat and
  screenshot gates: **android-emulator-harness**.
- What each developer-menu item and React Native DevTools panel means (shared with iOS):
  **expo-developer-tools**. This skill only opens, recognizes, and closes the menu.
- What makes an app addressable (`testID`, accessibility props): **mobile-accessibility**.
- The camera specialization: **android-emulator-mask-testing**.
- The same launches on iOS: **expo-ios-simulator**.

## References

- `references/launch-kinds.md`: the four launch kinds, how to tell them apart from the
  APK and from the device, and the next action for each.
- `references/development-builds.md`: Metro, reaching it from the emulator, the launch
  link and its forms, readiness, and what a relaunch does.
- `references/expo-go.md`: the Expo Go exception: its package, getting the matching
  version, the `exp://` link, and its limits.
- `references/known-prompts.md`: opening and closing the developer menu, and each
  recurring prompt with how to recognize, clear, and prevent it.
