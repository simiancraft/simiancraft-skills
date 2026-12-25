---
title: Launch kinds
summary: tell a standalone build, a debug build that expects Metro, a development build, and Expo Go apart from what the APK and the device report, and the next action for each
status: complete
sources:
  - "aapt2 dump badging and dump xmltree, and unzip -l, on three APKs built from one sample project with ./gradlew assembleDebug and assembleRelease (Expo SDK 58, React Native 0.88): a release build, a debug build without expo-dev-client, and a debug build with it"
  - "adb shell dumpsys activity activities, dumpsys package, pm path, adb pull, uiautomator dump, and logcat on emulator 37.3.10 (API 34 google_apis x86_64, booted headless), after installing and launching each of those APKs and Expo Go 58.0.7 and 59.0.2"
  - https://docs.expo.dev/develop/development-builds/faq/ (in production one bundle ships with the app; in development it is loaded from your machine; Expo Go is a pre-built app)
  - https://docs.expo.dev/versions/latest/sdk/dev-client/ (expo-dev-client adds the launcher UI to debug builds; the embeddedBundle option)
  - https://docs.expo.dev/guides/local-app-development/ (a debug build with expo-dev-client is a development build)
  - https://docs.expo.dev/more/expo-cli/ (the debug, debugOptimized, and release variants)
  - https://reactnative.dev/docs/debugging (the Dev Menu, LogBox, and React Native DevTools are disabled in release builds)
---

# Launch kinds

Reference for **expo-android-emulator**. The harness install step ends by reading the
foreground activity (**android-emulator-harness** `references/apk.md`, "Hand off at the
landing activity"). This file takes that read and decides what the launch needs next.

## The four kinds

| Kind | What it is | Where its JavaScript comes from |
|---|---|---|
| **Standalone** | a release or preview build of the app | a bundle inside the APK |
| **Debug build** | a debug build of the app without `expo-dev-client` | Metro, asked for at every start |
| **Development build** (dev client) | a debug build of the app that includes `expo-dev-client` | Metro, through the launcher screen or a launch link |
| **Expo Go** | Expo's own pre-built app; the project opens inside it | Metro, through an `exp://` link |

Expo's FAQ puts the split in one line: in production apps one bundle "is shipped with
the app itself", and in development it "is live reloaded from your local machine". The
first three kinds are your app under its own package. Expo Go is a different package
(`host.exp.exponent`), and your app's package is not installed at all.

## Before the install: read the APK

Three reads on the file settle the first three kinds without launching anything
(`$AAPT2` is defined in the harness `references/apk.md`):

```bash
"$AAPT2" dump badging app.apk | grep -c '^application-debuggable'    # 1 = a debug build
unzip -l app.apk | grep -c 'assets/index.android.bundle'             # 1 = JavaScript is embedded
"$AAPT2" dump xmltree --file AndroidManifest.xml app.apk \
  | grep -c 'expo.modules.devlauncher.launcher.DevLauncherActivity'  # 1 = expo-dev-client is in the build
```

| debuggable | embedded bundle | dev launcher activity | Kind |
|---|---|---|---|
| 0 | 1 | 0 | standalone |
| 1 | 0 | 0 | debug build; needs Metro |
| 1 | 0 | 1 | development build; needs Metro and a launch link |

Those are the three rows the sample builds gave. A combination outside the table was not
walked (the `debugOptimized` variant, or a development build configured with
`embeddedBundle`); for one of those, go by the landing state below.

With no APK file at hand (the build went in through `eas build:run` or
`./gradlew installDebug`), pull the installed one and run the same reads on it:

```bash
"$ADB" pull "$("$ADB" shell pm path "$PKG" | head -1 | cut -d: -f2 | tr -d '\r')" installed.apk
```

The device also reports the first column by itself:
`"$ADB" shell dumpsys package "$PKG" | grep -m1 'flags=\['` lists `DEBUGGABLE` for a
debug build and omits it for a release build.

## After the launch: read the landing state

Run the harness read (`"$ADB" shell dumpsys activity activities | grep ResumedActivity`)
and match the component it names:

| The read names | What is in front | Next action |
|---|---|---|
| `host.exp.exponent/.experience.HomeActivity` | Expo Go's home; no project is open | open the project by link: `expo-go.md` |
| `host.exp.exponent/.experience.ExperienceActivity` | a project open in Expo Go | wait for readiness, then drive: `expo-go.md` |
| `host.exp.exponent/.experience.ErrorActivity` | Expo Go refused the project | read the error text: `expo-go.md` |
| `<package>/expo.modules.devlauncher.launcher.DevLauncherActivity` | a development build on its launcher screen; no project is loaded | start Metro and open a launch link: `development-builds.md` |
| `<package>/expo.modules.devlauncher.launcher.errors.DevLauncherErrorActivity` | a development build that could not load the URL it was given | read the error text, fix the route to Metro: `development-builds.md` |
| `<package>/.MainActivity` (the app's own launcher activity) | not settled by the name; see below | settle it, then act |
| `android/com.android.internal.app.ResolverActivity` | the system "Open with" chooser | `known-prompts.md` |

For a permission dialog or a different package in front, the harness `references/apk.md`
already has the cases.

## Settling the app's own activity

The app's launcher activity in front fits three different states, so the name alone
proves nothing:

- a standalone build, running;
- a debug build, either running from Metro or stopped on a red error screen;
- a development build that has loaded a project, or that is about to show its launcher.

Settle it in this order.

1. **Read again a few seconds later.** On the first launch of the sample development
   build, the read taken as soon as the package appeared named `.MainActivity`, and the
   read six seconds later named `DevLauncherActivity`. A single early read can report a
   development build as the app's own activity.
2. **Use the APK reads above** if you have not: they say which of the three it can be.
3. **Read the screen**, with `"$MAESTRO" hierarchy` or the harness screenshot step:
   - **The app's own first screen.** The launch is done. For a standalone build nothing
     else was needed. For a debug or development build, Metro served it; the Metro log
     has an `Android Bundled` line for this launch.
   - **Nodes with the resource ids `<package>:id/rn_redbox_stack` and
     `rn_redbox_reload_button`.** A debug build that could not reach Metro; the screen
     reads "Unable to load script." See `known-prompts.md`.
   - **A node with the content description `Close` above `Reload` and `Go home`.** The
     developer menu is open over a loaded project. See `known-prompts.md`.

## What each kind can and cannot do

- **Standalone:** no dev server, no launch link, and none of the developer prompts.
  React Native's documentation says the Dev Menu, LogBox, and React Native DevTools "are
  disabled in release (production) builds", so there is no developer menu to open and no
  LogBox to clear. It is the right kind for an unattended run that only needs the app.
- **Debug build:** asks Metro for its JavaScript at each start and has the React Native
  developer menu. The address it asks is set in the build: the sample asked
  `10.0.2.2:8081` (its logcat read `Failed to connect to /10.0.2.2:8081` with no Metro
  up), and the same project built with `-PreactNativeDevServerPort=<port>` bundled from
  a Metro on that port.
- **Development build:** everything a debug build has, plus the launcher screen, launch
  links, and the Expo developer menu.
- **Expo Go:** runs only projects whose native code Expo Go already contains, and only
  for the SDK version that Expo Go was built for.

## See also

- `development-builds.md`: Metro, the launch link, and readiness.
- `expo-go.md`: the Expo Go package and its link.
- `known-prompts.md`: the red screen, the developer menu, and the chooser.
- **android-emulator-harness** `references/apk.md`: getting the APK, installing it, and
  the read this file starts from.
