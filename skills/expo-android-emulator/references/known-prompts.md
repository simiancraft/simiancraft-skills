---
title: Known prompts and the developer menu
summary: open and close the developer menu on the emulator, and recognize, clear, and prevent each recurring prompt an Expo or React Native launch raises (onboarding, the menu at launch, the tools button, LogBox, the red screen, the error activities, and the system chooser)
status: complete
sources:
  - https://docs.expo.dev/debugging/tools/ (opening the developer menu on Android; adb shell input keyevent 82; keeping the menu closed at launch)
  - https://reactnative.dev/docs/debugging (the Dev Menu shortcuts; LogBox; both disabled in release builds; an unrecoverable error is not dismissable)
  - https://docs.expo.dev/develop/development-builds/development-workflows/ (the __expo_disable_ parameters and what each prevents; EXPO_NO_DEV_MENU)
  - https://docs.expo.dev/versions/latest/sdk/dev-client/ (showMenuAtLaunch, skipOnboarding, and toolsButton defaults)
  - https://docs.expo.dev/more/expo-cli/ (M in the terminal UI opens the menu; EXPO_NO_DEV_MENU defaults to 1 when the CLI is not interactive)
  - https://docs.maestro.dev/maestro-flows/flow-control-and-logic/conditions (runFlow with when and visible runs its commands only when the selector is visible, and is skipped otherwise)
  - "adb shell input keyevent, dumpsys activity activities, uiautomator dump, logcat, and screenshots on emulator 37.3.10 (API 34 google_apis x86_64, booted headless), against a development build (expo-dev-client 58.0.23), a debug build without it (React Native 0.88.2), and Expo Go 58.0.7; Maestro 2.14.0 tapOn against each prompt, and runFlow with when and visible run with and without a wait for Metro's Bundled line, each bundle request held back 0, 8, and 20 seconds by a relay in front of Metro; labels drift across versions, re-read the hierarchy to confirm"
  - "adb shell am help (the trailing package argument) and adb shell pm help (query-activities), read on that emulator"
---

# Known prompts and the developer menu

Reference for **expo-android-emulator**. A launch that needs Metro raises overlays that a
flow did not ask for. Each one below has the same three parts: how to **recognize** it
from the foreground activity and the hierarchy, how to **clear** it by text, and how to
**prevent** it. Recognize from `"$MAESTRO" hierarchy` or
`"$ADB" exec-out uiautomator dump /dev/tty`; a screenshot confirms, it does not gate.
The texts and content descriptions are what the versions in the `sources:` block showed.

Most of these never appear when the launch link carries the three automation parameters
(`development-builds.md`, "The launch link"). Start there; this file is for the launch
that did not.

## Check before dismissing

The onboarding and Expo's developer menu take the app's nodes out of the hierarchy while
they are up, and whether either is up after a start depends on what the build has
already shown ("The developer menu open at launch"). Neither can be assumed, in either
direction, so the order after any start that carries no link is:

1. Wait for the bundle (`development-builds.md`, "Readiness").
2. Look for the onboarding, then for the menu, and clear only what is there.
3. Assert the app's own first screen.

Skipping step 2 failed both ways on the walk. With the menu open, a flow that went from
`launchApp` straight to `assertVisible` on the first screen failed, because that text
was not in the hierarchy. With no menu open, `- tapOn: "Close"` failed with
`Element not found`, and a Back key went to the app: the system launcher came to the
front.

In a Maestro flow, step 2 is `runFlow` with a `when: visible` condition, which runs its
commands when the selector is visible and is skipped when it is not. Step 1 is read on
the host, from the Metro log, so the sequence is two flows with the wait between them.
`launch.yaml` only starts the app:

```yaml
appId: com.example.app
---
- launchApp
```

`checks.yaml` has no `launchApp`, so it works on the app as the first flow left it:

```yaml
appId: com.example.app
---
- runFlow:
    when:
      visible: "This is the developer menu.*"
    commands:
      - tapOn: "Continue"
- runFlow:
    when:
      visible: "Go home"
    commands:
      - tapOn: "Close"
- assertVisible: "<text on your first screen>"
```

Count the `Bundled` lines before the launch, launch, wait for a new one, then run the
checks:

```bash
before=$(grep -c 'Android Bundled' /tmp/metro.log)
"$MAESTRO" test launch.yaml
for i in $(seq 1 240); do                               # up to 60 seconds
  [ "$(grep -c 'Android Bundled' /tmp/metro.log)" -gt "$before" ] && break
  sleep 0.25
done
[ "$(grep -c 'Android Bundled' /tmp/metro.log)" -gt "$before" ] || exit 1   # no bundle
"$MAESTRO" test checks.yaml
```

If no new line comes, the sequence stops before the checks; read the foreground activity
again (`development-builds.md`, "Readiness"). The onboarding comes first in
`checks.yaml` because clearing it leaves the menu open underneath. `Go home` is one of
the menu's labels on the version walked; pick a label your own app does not use.

The wait is what keeps the checks from running ahead of the menu. With `launchApp` and
the checks in one flow and nothing between them, the flow passed while Metro bundled in
14 to 350 ms. With each bundle request held back by a relay in front of Metro, for 8
seconds and for 20, that one flow failed in all four runs: both conditional steps were
skipped before the menu existed, and `assertVisible` then failed with
`Assertion is false`. The menu was up when the flow ended at 8 seconds and came up after
it ended at 20. From the same start, with the menu due at the relaunch, the sequence
above passed in all six runs, two each at 0, 8, and 20 seconds, and the menu step ran
every time. At 0 and at 8 seconds it also passed from the other two starting states:
nothing over the app (both steps skipped) and the onboarding with the menu (both ran).
Delays between 0 and 8 seconds were not tried.

## The developer menu

**Open it** with the menu key:

```bash
"$ADB" shell input keyevent 82
```

Expo and React Native both document this command for an emulator, beside the
`Cmd+M` / `Ctrl+M` shortcut and M in the Expo CLI terminal. The shortcut is typed into
the emulator's window and M into an interactive Expo CLI, and a headless run started
with `CI=1` has neither, so the key event is the one that works there. A release build
has no developer menu at all.

**Which menu opens** depends on the launch kind:

- **Development build and Expo Go:** Expo's menu. Its nodes include a control with the
  content description `Close`, then `Reload`, `Go home`, `Toggle performance monitor`,
  `Toggle element inspector`, `Open DevTools`, `Open React Native dev menu`, and
  `Fast Refresh`. While it is open, the app's own nodes are absent from the dump.
- **Debug build without `expo-dev-client`:** a system dialog titled
  `React Native Dev Menu`, listing `Reload`, `Open DevTools`, `Change Bundle Location`,
  `Toggle Element Inspector`, `Disable Fast Refresh`, `Show Perf Monitor`, and
  `Settings`.

**Close it** with the Back key (`"$ADB" shell input keyevent 4`), which closed both
menus. Expo's menu also closed on a second `keyevent 82` and on
`- tapOn: "Close"` from Maestro. The foreground activity does not change when the menu
opens (it stayed `.MainActivity` on the development build), so only the hierarchy shows
it.

What each item does and how to read the tools it opens is **expo-developer-tools**
(`references/dev-menu.md` and `references/react-native-devtools.md`). The element
inspector's overlay, which that skill describes as intercepting taps, was not walked on
Android.

## First-launch onboarding

- **Recognize:** in a development build or Expo Go, the texts "This is the developer
  menu. It gives you access to useful tools in your development builds." and `Continue`.
  Expo documents it for the first launch after installation; on the walk it appeared on
  the first project load after a `pm clear`.
- **Clear:** `- tapOn: "Continue"`. The developer menu is then open underneath; close it
  as above.
- **Prevent:** `__expo_disable_onboarding=1` on the launch link.

## The developer menu open at launch

- **Recognize:** Expo's menu, as described above, over a project that has just loaded.
  Read the hierarchy for it; it is conditional on what the build has already shown.
  Expo documents showing the menu at launch as the default (`showMenuAtLaunch` defaults
  to `true`), and a start that carries no link carries no parameter to stop it. On the
  walk the menu opened at a load when the build had not shown it since its data was
  cleared: at a link without `__expo_disable_auto_launch=1`, and at the first relaunch
  (the launcher intent, or a plain Maestro `launchApp`) of a build whose link had
  carried that parameter. Once the menu had been shown with no onboarding left over
  it, the next relaunch loaded the project with no menu, whether the menu had been
  closed or left open. An onboarding left up came back, with the menu, at the next
  relaunch. The cases are tabled in `development-builds.md`, "What a relaunch does".
- **Clear:** only after recognizing it: Back, or `- tapOn: "Close"`. Sent with no menu
  open, Back leaves the app and the tap fails ("Check before dismissing").
- **Prevent:** `__expo_disable_auto_launch=1` on the link, and do not restart the app
  after the link (`development-builds.md`, "What a relaunch does").

## The tools button

- **Recognize:** an `ImageView` with the content description `Tools`, drawn over the
  app. The app's own nodes stay in the dump beside it.
- **Clear:** it is not a dialog; it is the button that opens the developer menu. Leave
  it, and keep taps off it.
- **Prevent:** `__expo_disable_fab=1` on the link.

## LogBox

LogBox is React Native's in-app display of logged errors. On the development build
walked:

- **`console.warn`** drew nothing on the device. The message went to the Metro log as a
  ` WARN ` line.
- **`console.error`** drew a toast across the bottom of the screen: one node whose
  content description is `!, <message>`. On a 1080 by 2400 display its bounds were
  `[26,2146][1054,2271]`, so it covers whatever sits in that strip. The app's nodes stay
  in the dump and taps elsewhere still reach the app. Tapping the toast opens the full
  screen below.
- **An uncaught error** took the whole screen: `Log 1 of 1` (or `Log 2 of 2`), a heading
  such as `Uncaught Error` or `Console Error`, the message, the source frame, and
  controls with the content descriptions `Dismiss`, `Minimize`, and `Copy`. The app's
  nodes are absent from the dump while it is up.

To **clear** the full screen, `- tapOn: "Dismiss"` once per log; with two logs the first
tap showed the other one and the second returned the app. To clear a toast, tap it, then
`Dismiss`. React Native documents one case that cannot be cleared: after an
unrecoverable error such as a syntax error, LogBox stays until the code is fixed.

There is nothing to **prevent** here: a LogBox is the app reporting an error. Record it
(the Metro log has the same message as an ` ERROR ` line) before clearing it, and do not
let a flow tap through one unreported.

## The red "Unable to load script" screen

- **Recognize:** a debug build's `.MainActivity` in front, with nodes whose resource ids
  are `<package>:id/rn_redbox_stack`, `rn_redbox_dismiss_button`, and
  `rn_redbox_reload_button`. The screenshot reads "Unable to load script." and logcat
  has the cause:
  ```bash
  "$ADB" logcat -d | grep -E "Unable to load script|packager does not seem to be running"
  # ... The packager does not seem to be running as we got an IOException requesting its status: Failed to connect to /10.0.2.2:8081
  ```
- **Clear:** start Metro on the address that line names (`development-builds.md`, "Start
  Metro and check it is yours"), then launch the app again.
- **Prevent:** have Metro serving before the launch.

This screen belongs to a debug build without `expo-dev-client`. A development build
given a link it cannot reach shows the next one.

## The development build error screen

- **Recognize:** the read names
  `<package>/expo.modules.devlauncher.launcher.errors.DevLauncherErrorActivity`; the
  screen reads "There was a problem loading the project." above the exception text, with
  `Reload`, `Go home`, and `Copy`.
- **Clear:** fix what the exception names (on the walk, a `localhost` link with no
  `adb reverse`), then open the launch link again.
- **Prevent:** `development-builds.md`, "Reach Metro from the emulator".

## The Expo Go error screen

- **Recognize:** the read names `host.exp.exponent/.experience.ErrorActivity`; the
  heading node has the resource id `host.exp.exponent:id/error_header`.
- **Clear and prevent:** `expo-go.md`. The case walked was an Expo Go built for a
  different SDK than the project.

## The "Open with" chooser

- **Recognize:** the read names `android/com.android.internal.app.ResolverActivity`,
  and the title node reads `Open with`. It appears when a link's scheme is registered by
  more than one installed app. `am start -W` still prints `Status: ok`.
- **Clear:** Back, then send the link again with the package named (the sequence
  walked).
- **Prevent:** end the `am start` command with the package
  (`development-builds.md`, "Open it"), or check first which apps answer the scheme:
  ```bash
  "$ADB" shell cmd package query-activities --brief -a android.intent.action.VIEW -d "<scheme>://x"
  ```
  On the walk the generated `exp+<slug>` scheme was answered by the development build
  alone, while the scheme from its app config was also registered by a second installed
  app that set the same one.

## Runtime permission dialogs

Not an Expo prompt: a permission the app requests at start raises the system dialog on
any launch kind. Recognizing it and granting up front are in **android-emulator-harness**
`references/apk.md` ("Permission grants" and "Hand off at the landing activity").

## See also

- `development-builds.md`: the launch link and the parameters that prevent most of this.
- `launch-kinds.md`: which launch kind raises which screen.
- **expo-developer-tools** `references/opening.md` and `references/dev-menu.md`: the
  open-gesture matrix across platforms, and what each menu item does.
- **expo-ios-simulator** `references/known-prompts.md`: the same prompts on iOS.
