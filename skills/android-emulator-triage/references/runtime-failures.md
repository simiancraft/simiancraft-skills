---
title: Runtime failures
summary: the app installed and launched, then crashed, froze, or showed an error; split into the app's native runtime (uncaught exception, native crash, ANR, the system's crash dialogs) and the Expo / React Native runtime (an uncaught JavaScript error in release and in debug, a missing native module, a bundle that did not load, a blocked JavaScript thread)
status: complete
sources:
  - "adb logcat (the default buffers and -b crash), adb shell pidof, dumpsys activity activities, and uiautomator dump output on emulator 37.3.10 (API 34 google_apis x86_64, booted headless), adb 37.0.3"
  - "adb shell am force-stop of the running sample (am help: 'Completely stop the given application package.') on a second, shorter walk on the same emulator version and image: no line in the crash buffer, no pid, and the launcher in front"
  - "One sample app (Expo SDK 58.1.4, React Native 0.88.2) built debug and release, with buttons that throw from a press handler, call TurboModuleRegistry.getEnforcing on a module that is not there, log through console, and spin the JavaScript thread for 30 seconds; Metro from Expo CLI in CI mode"
  - "Induced failures: adb shell am crash (am help: 'Induce a VM crash in the specified package or process'), run-as <package> kill -SEGV <pid> on the debug build, and run-as <package> kill -STOP <pid> followed by a tap for the ANR. The ANR and the native crash are the system's real reports of an artificial cause"
  - https://developer.android.com/topic/performance/vitals/crash (a crash is an unexpected exit caused by an unhandled exception or signal)
  - https://developer.android.com/topic/performance/anrs/diagnose-and-fix-anrs (the input dispatch ANR; its default timeout of 5 seconds)
  - https://source.android.com/docs/core/tests/debug/native-crash (the tombstone, its header, and the ten numbered files)
  - https://reactnative.dev/docs/debugging (LogBox; the Dev Menu, LogBox, and DevTools are disabled in release builds)
  - https://docs.expo.dev/debugging/runtime-issues/ (a production crash carries little information; native logs show what Metro does not)
  - https://docs.expo.dev/workflow/using-libraries/ (Expo Go does not include the native code for every library; a development build does)
---

# Runtime failures

Reference for **android-emulator-triage**. The build installed and the app launched;
then it vanished, froze, or put an error on screen. The first job is to say which of
those happened, because a screenshot cannot: a crashed app, a frozen app, and an app
under an error overlay all look like "the screen I expected is not there".

## Classify with four reads

Take `T0` and the pid before the reproduction (`references/logging.md`, "Scope logcat
to the reproduction"), reproduce, then:

```bash
"$ADB" logcat -b crash -d -t "$T0" | grep -E "FATAL EXCEPTION|Process: |Fatal signal|>>> .* <<<"
"$ADB" logcat -d -t "$T0" | grep -A 3 "ANR in"
"$ADB" logcat -d -t "$T0" | grep -E "ReactNativeJS|Unable to (load script|download JS bundle)"
"$ADB" exec-out uiautomator dump /dev/tty | grep -oE 'resource-id="[^"]*(aerr_|rn_redbox)[^"]*"' | sort -u
```

| The reads show | It is | Section |
|---|---|---|
| `FATAL EXCEPTION` with your package on the `Process:` line | an uncaught exception | "Uncaught exception", or "An uncaught JavaScript error" when the exception is a `JavascriptException` |
| `Fatal signal`, and a block with `>>> <package> <<<` | a native crash | "Native crash" |
| `ANR in <package>` | the main thread stopped answering | "ANR" |
| `android:id/aerr_close` in the hierarchy | a system crash or ANR dialog is in front | "The system's dialogs" |
| `E ReactNativeJS` lines, an empty crash buffer | a JavaScript error with no crash record | "Is the app still there?" below, then "Expo / React Native runtime" |
| `rn_redbox` ids, with `Unable to load script` or `Unable to download JS bundle` | a debug build that got no bundle | "The bundle did not load" |
| nothing | no matching record in the retained window | "Is the app still there?" below |

A crash for some other package in the window is not yours; the `Process:` line and the
`>>> <package> <<<` line say whose it is.

### Is the app still there?

An empty read is the absence of a matching record in the window the device still
holds. It is not a statement about the process: a Maestro run clears the records from
before its flow, and a process stopped with `am force-stop` left no line in the crash
buffer at all. Before concluding that the app survived, read the package's pid and the
foreground activity, after the reproduction:

```bash
"$ADB" shell pidof -s "$PKG"                                       # nothing, exit 1: no process has the package
"$ADB" shell dumpsys activity activities | grep ResumedActivity    # the activity in front now
```

| The two reads show | It is | Next |
|---|---|---|
| a pid, and the app's own activity in front | an app that is there now, with no failure in the retained window | "A blocked JavaScript thread", then `references/automation-failures.md` |
| no pid, or another package in front | an app that left without a record in the window | the system's lines about the process, below |
| a pid that is not the one taken before | a process replaced in between | a flow's `launchApp` does that, and so does a crash followed by a relaunch; once a flow has cleared the log, neither read says which |

For an app that left with no crash record, the system still wrote about the process:

```bash
grep -E "Killing [0-9]+:$PKG/|Process $PKG .* has died" window.log
```

A forced stop printed `Killing <pid>:<package>/... : stop <package> ...`, and a crash
printed `Process <package> (pid <pid>) has died`. For a Maestro flow, read the flow's
`device-logcat.txt` as well (`references/logging.md`, "Maestro's debug output").
`references/logging.md`, "An empty read is not a live app", has the observations behind
each row.

## App-native runtime

### Uncaught exception

```text
E AndroidRuntime: FATAL EXCEPTION: main
E AndroidRuntime: Process: com.example.app, PID: 5772
E AndroidRuntime: <the exception class>: <its message>
E AndroidRuntime: 	at <frames>
```

The thread name follows `FATAL EXCEPTION:`, the exception and its frames follow the
`Process:` line, and all of it is in the crash buffer under the app's own pid. Around
it the system wrote `Force finishing activity <package>/<activity>` and
`Process <package> (pid <pid>) has died`. Afterward `pidof -s` printed nothing and
exited 1, and the foreground read named whatever had been underneath: the launcher in
one run, the previous app in another. **Next check:** read the first frame that belongs
to your code; `grep -A 12 "FATAL EXCEPTION" crash.log` is usually enough.

### Native crash

```text
F libc    : Fatal signal 11 (SIGSEGV), code 0 (...) in tid 8222 (...), pid 8222 (...)
F DEBUG   : *** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***
F DEBUG   : Cmdline: com.example.app
F DEBUG   : pid: 8222, tid: 8222, name: ...  >>> com.example.app <<<
F DEBUG   : signal 11 (SIGSEGV), ...
```

There is no `FATAL EXCEPTION` line, so a check that greps only for that passes a native
crash. The `Fatal signal` line comes from the app; the `DEBUG` block comes from a
separate process, so a `--pid` read shows one line of it. `tombstoned` logged
`Tombstone written to: tombstone_00`, and the process was reported dead as above.
**Next check:** the `backtrace:` lines of the `DEBUG` block, one per frame in the form
`#00 pc <address>  <library> (<function>+<offset>)`; the first frame in one of your
own libraries is the place to start. The complete record is the tombstone, which comes
back in a bug report (`references/logging.md`, "ANR traces, tombstones, and the bug
report"). Android keeps up to ten tombstones, numbered 00 to 09.

### ANR

```text
E ActivityManager: ANR in com.example.app (com.example.app/.MainActivity)
E ActivityManager: PID: 8367
E ActivityManager: Reason: Input dispatching timed out (... is not responding. Waited 5005ms for ...)
```

An input dispatch ANR means the app's main thread did not respond to an input event
within the timeout, 5 seconds by default. Everything about it differs from a crash:

- The system writes the block, not the app, and it is **not** in the crash buffer. A
  `--pid` read of the app showed none of it.
- The process is still alive (`pidof -s` printed the same pid) and the foreground read
  still named the app's activity.
- It arrives late. An `I WindowManager: ANR in Window{...}` line came about 5 seconds
  after the tap, and the `E ActivityManager: ANR in <package>` block 12 seconds after
  that, once the system had collected stacks. A window closed a few seconds after the
  tap has no ANR in it; wait before reading.

**Next check:** the stacks the system collected at the timeout. The log names the file
(`Dumping to /data/anr/anr_<timestamp>`), and it comes back in a bug report
(`references/logging.md`, "ANR traces, tombstones, and the bug report").

### The system's dialogs

The system raises a dialog over a failed app, and it changes what the other reads mean:

- **`<App name> keeps stopping`**, with `App info` (`android:id/aerr_app_info`) and
  `Close app` (`android:id/aerr_close`). The first crash of an app raised no dialog;
  a second crash within a minute did, in both apps tried, and the log gained
  `Showing crash dialog for package <package>`. While it was up the crashed process was
  still listed (`pidof -s` printed its pid), and after a relaunch the foreground read
  named the app's activity while the dump held the dialog's nodes and none of the app's.
  So a live pid and the right activity do not rule a crash out; the record in the crash
  buffer is what showed it.
- **`<App name> isn't responding`**, with `Close app` (`android:id/aerr_close`) and
  `Wait` (`android:id/aerr_wait`): the ANR dialog.

Read the log first, then clear the dialog by its text (`- tapOn: "Close app"`), and
start the app again before the next step.

### Not a crash

- **A permission dialog at launch.** The foreground read names
  `GrantPermissionsActivity`; it is a prompt waiting for an answer.
  **android-emulator-harness** `references/apk.md`, "Hand off at the landing activity".
- **Old behavior from a new build.** Check which binary is installed before reading
  anything else: **android-emulator-harness** `references/apk.md`, "Know which build
  you have".

## Expo / React Native runtime

The JavaScript layer fails in its own ways, and the same defect has two shapes
depending on the build.

### An uncaught JavaScript error

One `throw` in a press handler, on the two builds of the sample:

| | Release build | Debug build with Metro |
|---|---|---|
| On screen | the app is gone | LogBox, full screen: `Log 1 of 1`, `Uncaught Error`, the message, and the source frame |
| Crash buffer | `FATAL EXCEPTION: mqt_v_native`, then `com.facebook.react.common.JavascriptException: Error: <message>, stack:` | empty |
| Elsewhere in logcat | `has died` for the package | `E ReactNativeJS: [Error: <message>]` |
| Metro log | none; a release build has no Metro | ` ERROR  [Error: <message>]` |
| Process | dead | alive |
| Where the error is | frames such as `onPress@1:679338`, positions in the bundle | `App.js (19:26)`, the file, line, and column |

So a release build turns an uncaught JavaScript error into a crash, and a debug build
turns it into an overlay over a running app. React Native documents that LogBox is
disabled in release builds. **Next check:** a `JavascriptException` in a release build
names positions in the bundle, not in your source; reproduce the same step on a debug
build and read the file and line from LogBox or the Metro log. Recognizing and clearing
LogBox is **expo-android-emulator** `references/known-prompts.md`, "LogBox".

A check that greps logcat only for `FATAL EXCEPTION` passes the debug-build case, since
nothing crashed. Add your app's `ReactNativeJS` error lines to it when a JavaScript
error must fail the run.

### A missing native module

```text
com.facebook.react.common.JavascriptException: Invariant Violation:
  TurboModuleRegistry.getEnforcing(...): '<ModuleName>' could not be found. ...
```

The JavaScript ran, then asked for a native module that is not in the binary; on the
release build this was a `FATAL EXCEPTION` at the call. **Next check:** which binary is
running.

- In **Expo Go**, the binary is Expo's and does not include the native code for every
  library; the project needs a development build
  (**expo-android-emulator** `references/expo-go.md`, "Limits").
- In **your own build**, the binary on the device does not contain the module. Check
  first that the installed build is the one you think it is (**android-emulator-harness**
  `references/apk.md`, "Know which build you have"); if it predates the library,
  rebuild and reinstall.

### The bundle did not load

A debug build that gets no JavaScript has not crashed: the crash buffer was empty, the
process was alive, and the app's own activity was in front. What shows it is a red
screen, whose nodes carry `rn_redbox` resource ids (`rn_redbox_stack`,
`rn_redbox_dismiss_button`, `rn_redbox_reload_button`), and one of two causes in
logcat:

```bash
"$ADB" logcat -d -t "$T0" | grep -E "Unable to (load script|download JS bundle)|packager does not seem|DebugServerException"
```

- **Metro is out of reach.**
  `W unknown:ReactNative: The packager does not seem to be running as we got an IOException requesting its status: Failed to connect to /10.0.2.2:<port>`,
  then `java.lang.RuntimeException: Unable to load script.` The address in the first
  line is where the build looked. Starting Metro there, and the different screen a
  development build shows for the same cause, are **expo-android-emulator**
  `references/known-prompts.md` (its sections on the red "Unable to load script"
  screen and on the development build error screen) and
  `references/development-builds.md` ("Reach Metro from the emulator").
- **Metro answered, and the bundle failed to build.**
  `E unknown:ReactNative: Unable to download JS bundle`, then
  `com.facebook.react.common.DebugServerException: SyntaxError: <file>: Unexpected token (53:15)`.
  The red screen's first text node and the Metro log carry the same message. This is
  the debug-build shape of a failure that stops a release build at build time
  (`references/build-failures.md`, "The JavaScript bundle will not build"). **Next
  check:** the file and position in that line.

### A blocked JavaScript thread

A handler that spun in JavaScript for 30 seconds produced no ANR, no crash, and no
`ReactNativeJS` line while it ran: the process was alive, the hierarchy was complete,
and taps were accepted. Three taps sent during the 30 seconds all ran at once when the
loop ended, as their `ReactNativeJS` lines showed with one shared timestamp. An input
dispatch ANR is about the app's main thread, and none was raised here; only the
JavaScript was held up.

The tell is in the timestamps: `ReactNativeJS` lines for a tap that arrive long after
the tap, or in a burst. **Next check:** where the JavaScript time went, with the
Performance panel in **expo-developer-tools**
(`references/react-native-devtools.md`). Until then this is indistinguishable from a
tap that missed; see `references/automation-failures.md`, "The step passed and nothing
happened".

## See also

- `references/logging.md`: the scoped read, the line each failure writes, and the bug
  report.
- `references/automation-failures.md`: when every read here comes back clean.
- **expo-android-emulator** `references/known-prompts.md`: the Expo and React Native
  screens that sit over an app, and how to clear each.
- **android-emulator-harness**, the Assert step: the hard logcat gate these reads feed.
