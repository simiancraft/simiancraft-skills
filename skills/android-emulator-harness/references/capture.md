---
title: Asserting and capturing
summary: gate a check on logcat, capture the screen with adb exec-out screencap -p and read it, and keep one artifact bundle per check
status: complete
sources:
  - "adb help (logcat, -s SERIAL) and adb logcat --help on a booted API 34 emulator (-c, -d, -b and its default buffers)"
  - "adb shell screencap -h (-p; the image goes to stdout when no file name is given)"
  - "Observed, reproducible (API 34 google_apis emulator): the gate on a clean launch, on a crash raised with adb shell am crash (the AndroidRuntime FATAL EXCEPTION line), and on input sent to a stopped app process (the ANR in lines and their delay); the ActivityTaskManager Displayed line in the dump of a run of the smoke flow; the screenshot's size against adb shell wm size"
  - "grep --help (GNU grep 3.12: exit status 0 if any line is selected, 1 otherwise, 2 if an error occurs)"
  - https://developer.android.com/tools/adb (adb exec-out screencap -p > screen.png; exec-out returns raw data)
  - https://developer.android.com/tools/logcat (the buffers; run logcat --help for the options of the device at hand)
  - https://developer.android.com/topic/performance/vitals/crash (a sample trace opening with AndroidRuntime FATAL EXCEPTION)
  - https://developer.android.com/reference/java/lang/UnsatisfiedLinkError
---

# Asserting and capturing

Reference for **android-emulator-harness**. Two gates decide a check, in this order: the
device log, which is a hard gate, and a screenshot, which you read. A Maestro flow that
passed (`driving.md`) has satisfied neither on its own: an app can crash after the last
assertion, or render the right element on a broken screen. Commands use `$ADB` and
`$MAESTRO` from the block in `prerequisites.md`; add `-s <serial>` to each `adb` call when
more than one device is attached.

## The hard gate: logcat

Clear the log, act, dump the log, and search the dump. Any hit fails the check, and so
does a dump that cannot be trusted: a quiet search over an empty or unrelated file says
nothing about the app.

```bash
GATE='FATAL EXCEPTION|ANR in|UnsatisfiedLink'   # append your app's own error tags: |MyAppError
"$ADB" logcat -c                                # clear before the action
# ... the action: run the flow, launch, tap ...
"$ADB" logcat -d > logcat.txt                   # dump what the action produced, then exit
grep -iE "$GATE" logcat.txt                     # must print nothing and exit 1; 2 means grep itself failed
```

What each pattern catches:

- **`FATAL EXCEPTION`**: the `AndroidRuntime` line that opens the trace of an uncaught
  exception, the one that kills the process
  (`E AndroidRuntime: FATAL EXCEPTION: main`, then `Process: <package>, PID: <pid>`).
- **`ANR in`**: the app stopped responding. `WindowManager` and then `ActivityManager`
  each log a line starting `ANR in`, naming the window and the process.
- **`UnsatisfiedLink`**: an `UnsatisfiedLinkError`, thrown when a method declared `native`
  has no native definition to bind to. **android-emulator-mask-testing** documents one
  cause: an APK that ships no library for the emulator image's ABI.
- **Your app's own error tags**: whatever it logs when it fails without crashing.

Four things make the gate trustworthy:

- **`-c` before, `-d` after.** `-c` clears the log and `-d` dumps it and exits, so the
  dump is the slice the action produced. Without `-b`, logcat reads its default buffers,
  which on the API 34 image are `main,system,crash,kernel` (`"$ADB" logcat --help`); the
  crash trace is in that set.
- **Dump after the action has settled.** An ANR is logged seconds after the input that
  hit the hung app: the `WindowManager` line came 5 seconds after the tap, and the
  `ActivityManager` line 12 to 15 seconds after that (observed). A dump taken the instant
  a flow returns can miss it.
- **Check that every step ran.** `logcat -c` and `logcat -d` must each exit 0, and the
  search must exit exactly 1. grep exits 1 when it selected no line and 2 when an error
  occurred (`grep --help`), so "printed nothing" is also what a pattern that does not
  compile, or a dump file that was never written, looks like.
- **Assert the expected lines too.** A clean log also describes an app that never
  started, and a log from some other moment. Check that the line your app logs when it is
  ready IS present: `grep -c "<your app's ready line>" logcat.txt` is at least 1. Without
  one, the gate has not passed, whatever the search printed.

## The read gate: a screenshot

```bash
"$ADB" exec-out screencap -p > screen.png
file screen.png      # PNG image data, 1080 x 2400, ... (the display's own size)
```

`exec-out` returns the command's raw bytes, and `screencap` with no file name writes the
image to stdout, as a PNG with `-p`. The image is the emulator's display, in display
pixels (`"$ADB" shell wm size` reports the same size), so it works headless, and a
position in it is a position `adb shell input` and the hierarchy's `bounds` agree on
(`driving.md`).

Then **open the PNG and read it**. A file on disk is raw data, not a result: confirm the
expected screen rendered, the change you made is visible, and nothing sits on top of it
(an error overlay, a dialog, a keyboard). Do not pixel-diff animated or GPU-drawn
content; judge it structurally and by eye.

Inside a flow, `- takeScreenshot: <name>` captures the same screen mid-run; `driving.md`
says where Maestro puts the file.

## One bundle per check

Keep one folder per check, holding what both gates saw and what you concluded:

- `screen.png`: the screenshot you read.
- `logcat.txt`: the slice between `logcat -c` and `logcat -d`.
- `report.xml`: Maestro's JUnit report, when a flow drove the check.
- `verdict.txt`: pass or fail, and which gate decided it.

```bash
CHECK=/tmp/checks/search-opens; mkdir -p "$CHECK"
GATE='FATAL EXCEPTION|ANR in|UnsatisfiedLink'
READY='Displayed com.android.settings/'    # a line the app under test logs once it is up
"$ADB" logcat -c; cleared=$?
"$MAESTRO" test flows/smoke.yaml --format junit --output "$CHECK/report.xml"; flow=$?
"$ADB" exec-out screencap -p > "$CHECK/screen.png"
"$ADB" logcat -d > "$CHECK/logcat.txt"; dumped=$?
grep -iE "$GATE" "$CHECK/logcat.txt" > "$CHECK/gate-hits.txt"; hit=$?   # 0 a hit, 1 none, 2 grep failed
grep -qF -- "$READY" "$CHECK/logcat.txt"; ready=$?                      # 0 present, 1 absent, 2 grep failed
if   (( cleared != 0 ));         then gate="fail (logcat -c exited $cleared)"
elif (( dumped != 0 ));          then gate="fail (logcat -d exited $dumped)"
elif (( hit > 1 || ready > 1 )); then gate="fail (grep could not search the dump)"
elif (( hit == 0 ));             then gate="fail (gate pattern found; see gate-hits.txt)"
elif [[ -z $READY ]] || (( ready == 1 )); then gate="fail (ready line absent)"
else gate=pass; fi
echo "flow exit: $flow; logcat gate: $gate" > "$CHECK/verdict.txt"
[[ $flow -eq 0 && $gate == pass ]]         # the bundle's own exit status
```

The gate is `pass` only when all of these hold: the clear and the dump each exited 0,
both searches ran, the pattern matched nothing, and the ready line is in the dump. Each
other case writes its own `fail (...)` reason, and the last line makes the status of the
whole block non-zero. `READY` here matches the line `ActivityTaskManager` logged each time
the smoke flow launched Settings (`Displayed com.android.settings/.Settings for user 0:`
and a duration, observed on the API 34 image); replace it with a line your own app logs
when it is ready.

Read `screen.png`, then add what you saw to `verdict.txt`. The check passes only when
the flow exited 0, the gate passed, and the screenshot shows what it should. A
check that typed credentials leaves them in Maestro's own artifacts (`driving.md`); the
bundle above copies none of those, so keep it that way.

## See also

- `driving.md`: the Maestro flow that produces the state these gates judge.
- `lifecycle.md`: booting the emulator, and the fixed serial for `-s`.
- **android-emulator-mask-testing**: adds its own patterns to the logcat gate and a
  mask-specific reading of the screenshot.
