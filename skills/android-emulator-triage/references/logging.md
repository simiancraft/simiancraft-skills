---
title: Where the logs live, and scoping logcat to one reproduction
summary: bound a logcat read by time, process, and buffer around a reproduction; which line each hard failure writes and who writes it; a rehearsal that tells a runtime crash from a failed selector; why an empty read is not a live app, and the pid and foreground reads that say whether it is; Maestro's debug output, the Gradle log, the Metro log, and the bug report, indexed by layer
status: complete
sources:
  - "adb logcat --help read on a booted emulator (-b and its buffers, -c, -d, -t and -T TIME, --pid, -s, -e, -g, the filterspec, and the formats)"
  - "adb shell am help (crash: 'Induce a VM crash in the specified package or process'; force-stop: 'Completely stop the given application package.'), adb shell pidof --help, and adb help (bugreport [PATH], -s SERIAL)"
  - "maestro --help and maestro test --help (--device before the command, --debug-output, --flatten-debug-output), Maestro 2.14.0"
  - "Output on one walk: adb 37.0.3 and emulator 37.3.10 booted headless on an API 34 google_apis x86_64 image; Maestro 2.14.0; one sample app (Expo SDK 58.1.4, React Native 0.88.2) built debug and release. The crashes read here were induced: am crash, an error thrown from a press handler, run-as kill -SEGV on the debug build, and run-as kill -STOP followed by a tap for the ANR"
  - "Output on a second, shorter walk for the pid and liveness reads (emulator 37.3.10 on the same image, Maestro 2.14.0, the release build of the sample): the scope and read blocks around a running app crashed with am crash, a launch from not running, and a launch followed by am crash; am force-stop of the running app; the rehearsal's two runs with pidof and dumpsys activity activities read before and after"
  - https://developer.android.com/tools/logcat (the buffers, the crash buffer, the filter expression format, and the priorities)
  - https://developer.android.com/topic/performance/vitals/crash (an app crashes on an unhandled exception or signal; logcat once the crash reproduces)
  - https://developer.android.com/topic/performance/anrs/diagnose-and-fix-anrs (the input dispatch ANR and its 5 second default)
  - https://developer.android.com/studio/debug/bug-report (adb bugreport, the zip, and the FS folder)
  - https://source.android.com/docs/core/tests/debug/native-crash (the tombstone and its header line)
  - https://reactnative.dev/docs/debugging-native-code (the logcat filter React Native gives for an Android app)
  - https://docs.expo.dev/debugging/runtime-issues/ (native logs show what Metro and React Native DevTools do not)
  - https://docs.maestro.dev/maestro-flows/workspace-management/test-reports-and-artifacts (the default output folder and what a session folder holds)
---

# Where the logs live

Reference for **android-emulator-triage**. Each layer writes somewhere different, and
the right log usually names the cause outright. This file is the index the other three
point to, and it carries the one technique they all lean on: a logcat read bounded to a
single reproduction.

Every command uses `$ADB` and `$MAESTRO` from the variable block in
**android-emulator-harness** `references/prerequisites.md`. With more than one device
attached, name the target on every call: `"$ADB" -s <serial> ...` (a bare call answers
`error: more than one device/emulator`), and `"$MAESTRO" --device <serial> test ...`,
with the flag before the command.

## Scope logcat to the reproduction

logcat is a set of ring buffers that every process on the device writes to. On the
emulator walked, a 20 second flow put about 7,000 to 14,000 lines in them. A read with
no bounds answers for the whole history, so a crash from ten minutes ago fails today's
check and a real one hides in the noise. Bound the read on three sides: **when** (a
start time), **who** (the app's pid, taken before it can die), and **which buffer**.

```bash
PKG=com.example.app                                   # your package
T0="$("$ADB" shell "date '+%m-%d %H:%M:%S.000'")"     # the device's clock, in the form -t takes
PID="$("$ADB" shell pidof -s "$PKG")"                 # before the reproduction; empty when not running

# ... reproduce: the launch, the tap, or the Maestro flow ...

"$ADB" logcat -d -t "$T0" > window.log                # every line since T0, then exit
"$ADB" logcat -b crash -d -t "$T0" > crash.log        # the crash buffer alone, since T0
PID_NOW="$("$ADB" shell pidof -s "$PKG")"             # after it; empty when no process has the package
"$ADB" shell dumpsys activity activities | grep ResumedActivity    # the activity in front now
```

- **Take the time from the device.** `-t TIME` is compared with the log's own
  timestamps, which are the device's clock.
- **Quote the `date` format for the device's shell as well as the host's.** With only
  the host's quotes, the format was split at its space on the device, `T0` came back as
  `12-21`, and every read after it failed with
  `logcat: -t '12-21' not in time format.`
- **`-t TIME` prints the lines since that time and exits** (it implies `-d`). `-T TIME`
  does the same without exiting; use it to stream ("A reproduction longer than the
  buffer").
- **Nothing is cleared.** `-c` clears the entire log for every reader of that device.
  The harness's hard gate clears first because it wants an empty buffer to mean a clean
  run; a time bound gets the same window and keeps what led up to it.
- **Take the pid first.** After a crash `pidof -s` printed nothing and exited 1, so a
  pid read afterward is no pid at all.
- **A launch has no pid before it.** When the reproduction starts the app, `PID` is
  empty, and `--pid=` with an empty value failed with `logcat: pid  out of range.` and
  exit 1. The two reads into files take no pid and are complete either way.
  "Read the window" falls back to `PID_NOW` and skips the `--pid` read when both are
  empty, which is an app that started and died inside the window. Its pid is still in
  the files: on the system's `Start proc <pid>:<package>/...` line in `window.log`, and
  on the `Process: <package>, PID: <pid>` line in `crash.log`. In a script under
  `set -e`, the exit 1 of a `pidof -s` that finds nothing stopped the script at the
  assignment; write `pidof -s "$PKG" || true` inside the substitution there.
- **Read the pid and the foreground again afterward.** The last two lines of the block
  are what say whether the app is still there; no log read does
  ("An empty read is not a live app").
- **A Maestro run clears the log itself.** A marker line and a `FATAL EXCEPTION`, both
  written before `maestro test` started, were gone from `logcat -d` and from
  `-b crash` when the run ended, 2 of 2 on Maestro 2.14.0; the earliest line left was
  from the start of the flow. So read anything you need from before a flow before you
  start it. For the flow itself the window is intact, and Maestro keeps its own copy
  ("Maestro's debug output").

## Read the window

```bash
grep -E "FATAL EXCEPTION|Fatal signal|ANR in" window.log       # the three hard failures
grep -A 12 "FATAL EXCEPTION" crash.log                         # the exception and its first frames
APP_PID="${PID:-$PID_NOW}"                                     # a launch has no pid before it
[ -z "$APP_PID" ] || "$ADB" logcat -d -t "$T0" --pid="$APP_PID"   # only what the app itself wrote
"$ADB" logcat -d -t "$T0" -s AndroidRuntime:E ActivityManager:E libc:F DEBUG:F ReactNativeJS:V
```

The `--pid` read runs only with a pid to give it: the one from before the reproduction
or, for a launch, the one from after. With neither it is skipped, and the two greps
above it still read the whole window and the whole crash buffer.

The last line is a filterspec: `-s` silences every tag, then each `<tag>:<priority>`
lets one back in at that priority and above (`V`, `D`, `I`, `W`, `E`, `F`). `-e EXPR`
does the same job by regular expression, on the device.

Each hard failure writes a different line, from a different process:

| Failure | First line to match | Tag and priority | Written by | In `-b crash` |
|---|---|---|---|---|
| Uncaught Java or Kotlin exception | `FATAL EXCEPTION: <thread>`, then `Process: <package>, PID: <pid>` | `AndroidRuntime` `E` | the app | yes |
| Uncaught JavaScript error, release build | the same two lines, then `com.facebook.react.common.JavascriptException: <message>` | `AndroidRuntime` `E` | the app | yes |
| Native crash (a signal) | `Fatal signal 11 (SIGSEGV), ...` | `libc` `F` | the app | yes |
| Native crash, the report | `*** *** ***`, then `pid: <pid>, ... >>> <package> <<<` | `DEBUG` `F` | another process | yes |
| ANR | `ANR in <package> (<package>/<activity>)`, then `Reason: Input dispatching timed out` | `ActivityManager` `E` | the system | no |

Three consequences, each seen on the walk:

- **`FATAL EXCEPTION` alone does not match a native crash.** A segmentation fault wrote
  `Fatal signal` and a `DEBUG` block and no `FATAL EXCEPTION` line. Match all three
  patterns.
- **`--pid` is the app's own voice and nothing else.** It printed the exception, the
  `Fatal signal` line, and the app's `ReactNativeJS` lines. It printed neither the
  `DEBUG` block nor the `ANR in` block, which other processes write. Use it to read
  what the app said; never use an empty `--pid` read to rule out an ANR.
- **The crash buffer is the shortest read.** After a reproduction with no crash,
  `"$ADB" logcat -b crash -d -t "$T0"` printed nothing at all. An ANR is not there; grep
  the full window for `ANR in`. Nothing printed is not the same as nothing happened
  ("An empty read is not a live app").

JavaScript's console reaches logcat too, on debug and release builds alike:
`console.error` as `E ReactNativeJS: <message>` and `console.log` as
`I ReactNativeJS: <message>`. React Native's documentation gives the filter
`adb logcat "*:S" ReactNative:V ReactNativeJS:V` for an Android app. On the build
walked, React Native's native side logged under `unknown:ReactNative` instead, and that
filter printed nothing for a launch that wrote 33 such lines. When a tag filter comes
back empty, `grep ReactNative window.log` and read the tags your build uses.

## The example: a runtime crash, or a failed selector?

Both end a Maestro flow with a failed step and much the same words. This rehearsal runs
one flow twice against the Settings app, which every image has, so it needs no project.
The flow waits for a label that does not exist:

```yaml
# wait.yaml
appId: com.android.settings
---
- launchApp
- extendedWaitUntil:
    visible: "No such label"
    timeout: 15000
```

Run it as it is, then run it again with a crash induced in the middle of the wait
(`am crash` is the activity manager's own command for this):

```bash
T0="$("$ADB" shell "date '+%m-%d %H:%M:%S.000'")"
"$MAESTRO" --device <serial> test wait.yaml                       # run 1: a selector that is not there
"$ADB" logcat -b crash -d -t "$T0" | grep -E "FATAL EXCEPTION|Process: "
"$ADB" shell pidof -s com.android.settings
"$ADB" shell dumpsys activity activities | grep ResumedActivity

T0="$("$ADB" shell "date '+%m-%d %H:%M:%S.000'")"
( sleep 12; "$ADB" shell am crash com.android.settings ) &        # run 2: the app dies mid-wait
"$MAESTRO" --device <serial> test wait.yaml
"$ADB" logcat -b crash -d -t "$T0" | grep -E "FATAL EXCEPTION|Process: "
"$ADB" shell pidof -s com.android.settings
"$ADB" shell dumpsys activity activities | grep ResumedActivity
```

| Read | Run 1: failed selector | Run 2: runtime crash |
|---|---|---|
| Maestro's exit code | 1 | 1 |
| Maestro's failed step | the `extendedWaitUntil` step | the same step |
| The crash buffer since `T0` | no output | `FATAL EXCEPTION: main` and `Process: com.android.settings, PID: <pid>` |
| `pidof -s` after the flow | a pid | nothing, exit 1 |
| The foreground after the flow | `com.android.settings/.Settings` | the launcher's activity |

Maestro's own output does not separate the two; it reports what it could not find, not
why. The crash record does, and its `Process:` line says whose crash it was. The same
held on the sample app with no induced crash: a flow whose tap threw an uncaught error
in a release build printed `Tap on id: throw-js... COMPLETED`, then
`Assertion is false: id: ready is visible`, and listed a wrong selector first among its
possible causes, while the crash buffer held the `FATAL EXCEPTION` for the app's
package. A flow with a selector that never existed printed
`Element not found: Id matching regex: no-such-id` and left the crash buffer empty.

### An empty read is not a live app

Run 1's empty crash buffer means one thing: the retained window since `T0` holds no
matching record. It does not show that the app survived, for three reasons:

- **The window may not reach back to `T0`.** A Maestro run clears the log when its flow
  starts ("Scope logcat to the reproduction"), so a crash between `T0` and the start of
  the flow leaves nothing to read, and a busy device can push old lines out
  ("A reproduction longer than the buffer").
- **A process can go without a crash record.** After `am force-stop` of the running
  sample, the crash buffer since `T0` was empty and the window had no `FATAL EXCEPTION`,
  `Fatal signal`, or `ANR in` line; `pidof -s` printed nothing and the launcher was in
  front. What the window did hold was the system's `Force stopping <package>` line and
  its `Killing <pid>:<package>/... : stop <package> ...` line.
- **The pid can change with no crash.** With Settings already running before run 1, the
  pid after the flow was not the one from before it, and nothing had crashed; the flow
  begins with `launchApp`, which started a new process.

So after the reproduction, and before concluding that the app survived or going on to
the selector, read the two things a log cannot show:

```bash
"$ADB" shell pidof -s "$PKG"                                       # nothing, exit 1: no process has the package
"$ADB" shell dumpsys activity activities | grep ResumedActivity    # the activity in front now
```

| After the reproduction | It means |
|---|---|
| A pid, the app's own activity in front, and no record in either read | the app is there; the question becomes what is on screen: `references/automation-failures.md` |
| No pid, or another package in front | the app left, with or without a record: `references/runtime-failures.md` |
| A pid that is not the one from before | the process was replaced in between; a flow's `launchApp` does that, and so does a crash followed by a relaunch |

The pid and the activity do not clear the app alone either: the system's crash dialog
keeps both (`references/runtime-failures.md`, "The system's dialogs"). The empty read,
the pid, the activity, and a hierarchy with the app's nodes in it together are what
send a failed step to `references/automation-failures.md`.

## A reproduction longer than the buffer

`"$ADB" logcat -g` prints each buffer's size (2 MiB each on the image walked). A long
reproduction on a busy device can push its own first lines out before you read. Stream
to a file for the length of the reproduction instead:

```bash
"$ADB" logcat -T "$T0" > stream.log &
LOGCAT=$!
# ... reproduce ...
kill "$LOGCAT"
```

The stream starts from `T0`, so lines written before it connected are in it. One stream
of nine on the walk still missed a line written about half a second after it started,
which the `-d -t` read of the same window had. Let the stream run for a second before
the reproduction, and keep the `-d -t` read as the check while the buffer still holds
the window.

## Maestro's debug output

Every `maestro test` run writes a folder of artifacts: under `~/.maestro/tests/` by
default, or where `--debug-output <dir>` points. `--flatten-debug-output` drops the
timestamped subfolder, which makes the paths predictable:

```bash
"$MAESTRO" --device <serial> test flow.yaml --debug-output ./maestro-debug --flatten-debug-output
```

With those two flags, a run of `flow.yaml` left:

- `maestro-debug/maestro.log`: the driver's own log, one line per step state.
- `maestro-debug/flow/commands.json`: each step with its status and its duration in
  milliseconds.
- `maestro-debug/flow/logs/device-logcat.txt`: the device log for the flow. It held the
  `FATAL EXCEPTION` on the run that crashed and none on the run that did not, so
  `grep -E "FATAL EXCEPTION|Fatal signal|ANR in"` on this file answers the question
  above from Maestro's artifacts alone. Its lines are in another logcat format
  (`E/AndroidRuntime( <pid>): ...`), so match the message, not the columns.
- On a failed step only: `maestro-debug/flow/screenshots/step-<n>-<command>-<selector>.png`
  and `maestro-debug/flow/screen-hierarchy/step-<n>-<command>-<selector>.json`, the
  screen and the view hierarchy at the moment the step failed. A passing run left
  neither folder.

## The build log

A build failure's log is Gradle's console output, nothing on the device. Keep it in a
file (`./gradlew assembleDebug > build.log 2>&1`) and read it as
`references/build-failures.md` describes. An EAS build's log is on the build's page,
phase by phase.

## The JavaScript log

For a debug or development build, the Metro terminal (the `expo start` process) is the
JavaScript log: a bundling failure, each ` ERROR ` and ` WARN ` line, and the
`Android Bundled` line that marks a finished bundle. Send it to a file, as
**expo-android-emulator** `references/development-builds.md` does. A release build has
no Metro; its JavaScript console is the `ReactNativeJS` tag in logcat.

## ANR traces, tombstones, and the bug report

logcat carries the headline of an ANR and of a native crash; the full record is a file
on the device that the shell user could not read on the image walked
(`head: /data/anr/<file>: Permission denied`, `ls: /data/tombstones: Permission denied`).
A bug report brings both back:

```bash
"$ADB" bugreport bug.zip
unzip -l bug.zip | grep -E "FS/data/(anr|tombstones)/"
#   FS/data/anr/anr_<timestamp>
#   FS/data/tombstones/tombstone_00
```

The trace file names its process in a `Cmd line:` line; the tombstone opens with the
same `*** *** ***` header and `>>> <package> <<<` line as the `DEBUG` block in logcat.
The zip also holds `bugreport-<build>-<date>.txt`, which Android's documentation calls
its most important file.

## Index by layer

- **Build** -> Gradle's console output, or the EAS build page
  (`references/build-failures.md`).
- **Runtime, app-native** -> the crash buffer, the `ANR in` block, and the bug report
  (`references/runtime-failures.md`).
- **Runtime, Expo / React Native** -> the `ReactNativeJS` tag, the Metro log, and the
  screen itself (`references/runtime-failures.md`).
- **Automation** -> Maestro's console output and debug folder, then the live hierarchy
  (`references/automation-failures.md`).
