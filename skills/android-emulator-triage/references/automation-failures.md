---
title: Automation failures
summary: the app runs and a Maestro step fails or does nothing; what Maestro's failure lines do and do not say, then the causes in the order to rule them out (not a crash, the wrong device or app, a flow that does not parse, something on top, too early, a selector that drifted, an element that is not addressable, and a step that passed with no effect)
status: complete
sources:
  - "maestro test, maestro check-syntax, and maestro hierarchy output, and the debug folder each run wrote (Maestro 2.14.0), against the Settings app and one sample app on emulator 37.3.10 (API 34 google_apis x86_64, booted headless)"
  - "maestro --help and maestro test --help (--device, --debug-output, --flatten-debug-output, check-syntax, hierarchy)"
  - "adb devices, adb exec-out uiautomator dump, and dumpsys activity activities output on that emulator"
  - https://docs.maestro.dev/reference/commands-available/assertvisible (it waits for the element; the stated wait of up to 7 seconds)
  - https://docs.maestro.dev/reference/commands-available/extendedwaituntil (wait until an element is visible or not; timeout in milliseconds)
  - https://docs.maestro.dev/reference/commands-available/tapon (retryTapIfNoChange, waitToSettleTimeoutMs)
  - https://docs.maestro.dev/reference/commands-available/launchapp (it stops the running app before launching it again; stopApp, clearState)
  - https://docs.maestro.dev/maestro-flows/flow-control-and-logic/specify-and-start-devices (the --device flag goes before the test command)
  - https://docs.maestro.dev/get-started/supported-platform/react-native (testID maps to id)
  - https://developer.android.com/tools/adb (the device states adb devices prints)
---

# Automation failures

Reference for **android-emulator-triage**. The app is installed and something is on
screen, and a Maestro step failed, or passed and changed nothing. Maestro reports what
it could not find, never why, so the same two lines cover many causes. Work down
this file in order; the early checks are the cheap ones and the ones that send you to
another layer.

## What Maestro's failure says

A failed run exits 1 and prints the failed step, one line of reason, a list of possible
causes, and the path of its debug folder:

```text
Tap on id: no-such-id... FAILED
Element not found: Id matching regex: no-such-id
...
==== Debug output (logs & screenshots) ====
<the debug folder>
```

| Reason line | Step kind | What it establishes |
|---|---|---|
| `Element not found: <selector>` | an action (`tapOn`) | no node matched when the wait ran out |
| `Assertion is false: <selector> is visible` | `assertVisible`, `extendedWaitUntil` | the same, for an assertion |
| `Package <id> is not installed` | `launchApp` | the `appId` names nothing on this device |
| `Invalid Command: <name> at <file>:<line>:<column>` | before any step | the flow file did not parse |
| `Device <serial> was requested, but it is not connected.` | before any step | Maestro has no such device |

The first two say only that a selector matched nothing. A crashed app, a dialog in
front, a screen still loading, and a wrong selector all produce them, and Maestro
printed the same three possible causes under each, whichever it was.

Run with `--debug-output <dir> --flatten-debug-output` so the evidence lands where you
can find it (`references/logging.md`, "Maestro's debug output").

## 1. Rule out a crash first

```bash
grep -cE "FATAL EXCEPTION|Fatal signal|ANR in" <debug folder>/<flow>/logs/device-logcat.txt
```

Zero means no crash was logged during the flow. It does not yet mean the app is alive;
step 3 reads the pid and what is in front before any selector work. (An ANR's
block can land after a short flow has ended; `references/runtime-failures.md`, "ANR".)
Anything else is `references/runtime-failures.md`. The demonstration that
this one read separates the two is in `references/logging.md`, "The example: a runtime
crash, or a failed selector?". A second tell from the same folder: the hierarchy saved
at the failed step lists resource ids from another package when the app under test is
no longer in front.

```bash
grep -oE '"(text|resource-id|accessibilityText)" : "[^"]+"' \
  <debug folder>/<flow>/screen-hierarchy/step-*.json | sort -u
```

## 2. The right device, the right app, a flow that parses

- **Device.** `"$ADB" devices` must list the serial in the `device` state; Android
  documents `offline` as not connected to adb or not responding. With more than one
  device attached, name it, with the flag before the command:
  `"$MAESTRO" --device <serial> test flow.yaml`. A serial that is not attached fails at
  once with the `was requested, but it is not connected` line. A flow that ran against
  another emulator fails for reasons that have nothing to do with the flow.
- **App.** `Package <id> is not installed` means the `appId` header is wrong or the
  install never happened. Read the package from the APK or the device
  (**android-emulator-harness** `references/apk.md`, "Find the package"). A project
  open in Expo Go has no package of its own; it is started by a link instead
  (**expo-android-emulator** `references/expo-go.md`).
- **Flow file.** `"$MAESTRO" check-syntax flow.yaml` points at the line and suggests the
  command (`` `tapOnn` is not a valid command. Did you mean `tapOn`? ``), and exits 1
  when a file has errors.

## 3. Something is on top of the app

A window over the app hides the app's nodes or covers the control. Read what is in
front before reading the selector:

```bash
"$ADB" shell pidof -s com.example.app        # nothing, exit 1: no process has the package
"$ADB" shell dumpsys activity activities | grep ResumedActivity
"$MAESTRO" --device <serial> hierarchy | grep -oE '"(text|resource-id|accessibilityText)" : "[^"]+"' | sort -u
```

| In front | The tell | Where it is handled |
|---|---|---|
| The system's crash dialog | `android:id/aerr_close`, the text `<App name> keeps stopping` | `references/runtime-failures.md`, "The system's dialogs" |
| The system's ANR dialog | `android:id/aerr_wait`, the text `<App name> isn't responding` | the same section |
| A runtime permission dialog | the foreground read names `GrantPermissionsActivity` | **android-emulator-harness** `references/apk.md`, "Permission grants" |
| The red screen of a debug build | `rn_redbox` resource ids | `references/runtime-failures.md`, "The bundle did not load" |
| LogBox, the developer menu, its onboarding, a development build's error screen, the "Open with" chooser | each one's texts and activity | **expo-android-emulator** `references/known-prompts.md` |
| Another app, or the launcher | the foreground read names another package, or `pidof -s` prints nothing | the app left, with or without a crash record: `references/logging.md`, "An empty read is not a live app" |

With a system dialog up, the foreground read named the app's own activity in two cases
(the ANR dialog, and a crash dialog after a relaunch) and the launcher in a third, so
the activity name alone does not clear this step; the hierarchy does.

## 4. Too early

A launch returning is not a screen being ready. `assertVisible` and `tapOn` wait
before they fail, and `extendedWaitUntil` waits as long as its `timeout` says:

- On the walk a failed `tapOn` gave up after 16.0 seconds and a failed `assertVisible`
  after 17.0. Maestro's documentation states "up to 7 seconds" for `assertVisible`, so
  measure on your version (`commands.json` in the debug folder has each step's duration)
  before leaning on either number.
- An `extendedWaitUntil` with `timeout: 15000` failed at 15.1 seconds.

A first screen that needs longer than that (a first JavaScript bundle, a login round
trip) needs an explicit wait on something from that screen:

```yaml
- extendedWaitUntil:
    visible:
      id: "home-screen"
    timeout: 60000
```

For an Expo or React Native app that loads from Metro, a selector wait is the wrong
gate while the bundle is still building, and a prompt can hide the app's nodes for as
long as you wait; the bundle gate and the order of checks are **expo-android-emulator**
`references/development-builds.md` ("Readiness") and `references/known-prompts.md`
("Check before dismissing"). The tell for "too early" is timing: on the walk recorded
there, one flow passed while the bundle took under half a second and failed when it
took eight.

## 5. The selector does not match what is there

With the app in front, alive, and loaded, compare the selector with the screen as it
was when the step failed: the saved hierarchy and screenshot from step 1, or the live
tree.

- **By id.** The failure reads `Id matching regex: <value>`, so the value is matched
  against each node's `resource-id`. A React Native `testID` is what Maestro maps to
  `id`; on the sample it appeared in the dump as the node's `resource-id` exactly as
  written in the source. No such node means the `testID` is not set on that component,
  is spelled differently, or the build on the device predates it (harness
  `references/apk.md`, "Know which build you have").
- **By text.** The failure reads `Text matching regex: <value>`. Visible text drifts
  with copy, locale, and version, so a selector copied from another build can match
  nothing; re-read the current text from the hierarchy. On the sample, a pressable's
  label was that node's `content-desc`, and the text sat on a child node. A text
  selector also matched a content description on the walk recorded in
  **expo-android-emulator** `references/known-prompts.md` (the `Close` control).
- **Both are regular expressions,** as the two failure lines say. Read an id or a label
  that holds characters such as `(`, `+`, or `?` with that in mind.

Prefer the id once it exists; it survives copy changes. What makes an element
addressable in the first place is **mobile-accessibility**.

## 6. The element is not in the tree at all

If the screenshot shows the control and neither `"$MAESTRO" hierarchy` nor
`"$ADB" exec-out uiautomator dump /dev/tty` has a node for it, the app does not expose
it to the accessibility tree. Why, and the source fix, are **mobile-accessibility**.
The coordinate fallback for a custom-rendered surface that cannot be fixed is in the
harness `SKILL.md` (the last-resort note under driving with Maestro).

## The step passed and nothing happened

Maestro reports a tap as `COMPLETED` when it dispatched the tap, which is not the app
acting on it. On the sample, `Tap on id: throw-js... COMPLETED` was the step that
crashed the app. Three causes leave a passed step with no effect:

- **The app's JavaScript thread was busy.** Taps were accepted and ran 30 seconds
  late, with no log line in between (`references/runtime-failures.md`, "A blocked
  JavaScript thread").
- **The tap landed on something else.** An overlay from step 3 can arrive between the
  previous assertion and the tap; the saved or live hierarchy shows it.
- **The handler ran and reported an error without crashing.** Read the app's
  `ReactNativeJS` lines for the window (`references/logging.md`).

Assert the effect after every action that matters (the next screen's id, a changed
text), so a tap with no effect fails at the step that caused it and not three steps
later.

## See also

- `references/logging.md`: Maestro's debug folder, and the scoped logcat read.
- `references/runtime-failures.md`: crashes, ANRs, and the system's dialogs.
- **android-emulator-harness** `SKILL.md`: driving with Maestro, `hierarchy`, and
  selectors.
- **expo-android-emulator** `references/known-prompts.md`: the Expo and React Native
  overlays, each with how to recognize and clear it.
- **mobile-accessibility**: why an element is or is not addressable.
