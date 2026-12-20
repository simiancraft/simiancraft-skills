---
title: Emulator UI lexicon
summary: the emulator's host window (toolbar and Extended controls) versus the Android display, what -no-window removes, and the adb or console command that replaces each control, or the explicit limit where none does
status: complete
sources:
  - "emulator -help, -help-no-window, -help-qt-hide-window, and -help-save-path (ship with the installed emulator)"
  - "Emulator console help, read through adb: adb emu help, help-verbose, and help <command> for avd, rotate, screenrecord, power, gsm, sms, geo, sensor, finger, network, multidisplay, fold, and event"
  - "adb help (emu COMMAND, exec-out, bugreport) and the usage text adb shell input prints on a booted emulator"
  - "Replies and readbacks on emulator 37.3.10 booted with -no-window (API 34 google_apis x86_64 image): avd windowtype, rotate, screenrecord, power, sensor, gsm, sms, finger, fold, and avd snapshot list, read back with dumpsys power, battery, window, telephony.registry, and notification"
  - https://developer.android.com/studio/run/emulator (the toolbar table, the mouse gestures table, the panel in a separate window)
  - https://developer.android.com/studio/run/emulator-extended-controls (the Extended controls table; opened with More)
  - https://developer.android.com/studio/run/emulator-launch-separate-window (embedded in Android Studio by default)
  - https://developer.android.com/studio/run/emulator-commandline (-no-window; -qt-hide-window as the Android Studio launch)
  - https://developer.android.com/studio/run/emulator-console (adb emu, the command reference, the headless notes on proxy and resize-display)
  - https://developer.android.com/studio/run/emulator-record-screen (Record and Playback, adb emu screenrecord)
  - https://developer.android.com/studio/run/emulator-snapshots (the Snapshots pane)
  - https://developer.android.com/tools/adb (screencap, exec-out, screenrecord and its limits)
  - https://developer.android.com/reference/android/view/KeyEvent (the KEYCODE_ names)
---

# Emulator UI lexicon

Reference for **android-emulator-harness**. Every command uses `$ADB` and `$EMU` from the
block in `prerequisites.md`; add `-s emulator-<port>` when more than one device is
attached (`lifecycle.md`). The emulator is a host program around a virtual device. The
harness boots it with `-no-window`, so none of its host UI exists in a run; this file
names that UI, so a control you read about in the Android documentation can be traced
to the command that replaces it, or to a plain statement that nothing does.

## Host window versus Android display

Two things are easy to mistake for one another:

- **The Android display** is what Android itself renders: the status bar, the app, and
  the system navigation. `screencap` captures it, Maestro's hierarchy describes it, and
  taps land on it. It exists in every mode.
- **The host window** is the emulator's own UI around that display: the **toolbar** (a
  panel on the right side of a separate window) and the **Extended controls** window
  that the toolbar's **More** button opens. It is not part of Android, so it never
  appears in `screencap` output or in a view hierarchy, and no selector reaches it.

Back, Home, and Overview exist on both sides: as toolbar buttons on the host, and as
Android's own navigation on the display. Only the second is something a flow can select.

The emulator shows itself in one of three ways:

| Mode | How it starts | Host UI |
|---|---|---|
| Separate window | `emulator -avd <name>` | toolbar panel beside the display, full Extended controls |
| Inside Android Studio | Studio's default; it adds `-qt-hide-window` and gRPC flags | the toolbar sits in Studio's tool window; some Extended controls are absent |
| Headless | `-no-window` (the harness, `lifecycle.md`) | none |

Ask a running emulator which it is:

```bash
$ADB emu avd windowtype     # windowtype=headless under -no-window
```

The console help describes the command as "query virtual device headless or qtwindow";
only the headless reply was observed for this file.

## What `-no-window` removes

All of the host window: the toolbar, the More button, the Extended controls window, the
window title that shows the console port, the mouse gestures on the display, and the
host keyboard shortcuts (Control+M for Menu, F1 for the shortcut list). The virtual
device is unchanged, and the Android documentation names what is left: "You can access
the emulator through `adb` or the console."

Those are the two substitutes used below:

- **`adb shell`** runs a command inside Android (`input`, `dumpsys`, `screencap`).
- **The emulator console** changes the virtual hardware. `$ADB emu <command>` sends one
  console command and returns. List them with `$ADB emu help`, and read one with
  `$ADB emu help <command>`. A reply ends in `OK`, or is `KO: <reason>` on refusal.

## Toolbar actions

| Toolbar button | Without the window |
|---|---|
| Close | `$ADB emu kill` (teardown, `lifecycle.md`) |
| Minimize, Resize, and Enter zoom mode | nothing to replace; they change the window, never the device |
| Power | `$ADB shell input keyevent KEYCODE_POWER` |
| Volume up, Volume down | `$ADB shell input keyevent KEYCODE_VOLUME_UP` (or `KEYCODE_VOLUME_DOWN`) |
| Rotate left, Rotate right | `$ADB emu rotate`, one direction only (below) |
| Take screenshot | `$ADB exec-out screencap -p > shot.png` |
| Back, Home, and Overview | `$ADB shell input keyevent KEYCODE_BACK` (or `KEYCODE_HOME`, `KEYCODE_APP_SWITCH`) |
| Fold, Unfold | `$ADB emu fold`, `$ADB emu unfold`; a non-foldable AVD answers `KO: Device is not foldable` |
| Menu (Control+M) | `$ADB shell input keyevent KEYCODE_MENU` (key code 82) |
| More | no window to open; use the next table |

The Wear OS buttons (Button 1, Button 2, Palm, and Tilt) were not traced. Of the rows
above, Power, Home, Rotate, Take screenshot, and Fold were run headless for this file;
the volume, Back, Overview, and Menu key events were sent or taken from the key code
reference, and their effect was not read back.

`input keyevent` takes a key code number or name; `$ADB shell input` prints the usage.
Confirm a key press by its effect, not by the exit status:

```bash
$ADB shell input keyevent KEYCODE_POWER
$ADB shell dumpsys power | grep -m1 mWakefulness=    # Awake -> Asleep, and back on the next press
```

**Rotation.** `$ADB emu rotate` turns the device 90 degrees clockwise per call (the
console help says so, and the accelerometer reading from `$ADB emu sensor get acceleration`
moves a quarter turn each time). The Android command reference describes the same
command as "counterclockwise in 45 degree increments"; the installed tool is the
authority. There is no opposite direction: Rotate left is three calls. The display
follows only when auto-rotate is on and the foreground app allows the orientation, so
read the result back:

```bash
$ADB emu rotate
$ADB shell dumpsys window displays | grep -m1 -o "mCurrentRotation=[A-Z_0-9]*"
```

With a rotatable app in front, one call moved `ROTATION_0` to `ROTATION_270`; on a home
screen that stays in portrait the value did not change at all.

**Screenshots.** `screencap` reads the Android display, so it is the same image in every
mode and is the harness's capture. The console has its own, `$ADB emu screenrecord
screenshot <host-dir>`, which writes `Screenshot_<number>.png` on the host; on emulator
37.3.10 that image follows the device's physical rotation even when the display has not
rotated, so it can disagree with `screencap`. The windowed button saves to the
Screenshot save location setting; `-save-path` at launch overrides it.

## Extended controls

| Panel | Without the window |
|---|---|
| Displays | `$ADB emu multidisplay add <index> <width> <height> <dpi> <flag>`, `multidisplay del <index>` |
| Cellular | `$ADB emu network speed`, `network delay`, `gsm signal`, `gsm data`, and `gsm voice`; `network status` reads it back |
| Battery | `$ADB emu power capacity <0-100>`, `power ac on\|off`, `power status`, and `power health` |
| Camera | `$ADB emu virtualscene-image` for the virtual scene; a camera feed is **android-emulator-mask-testing** |
| Location | `$ADB emu geo fix <longitude> <latitude>` for a single point |
| Phone | `$ADB emu gsm call <number>`, `gsm cancel <number>`, and `sms send <number> <text>` |
| Directional Pad | `$ADB shell input keyevent KEYCODE_DPAD_UP` (and `_DOWN`, `_LEFT`, `_RIGHT`, `_CENTER`) |
| Microphone | `$ADB emu avd hostmicon`, `avd hostmicoff`; Voice Assist is `input keyevent KEYCODE_ASSIST` |
| Fingerprint | `$ADB emu finger touch <id>`, `finger remove` |
| Virtual sensors | `$ADB emu sensor status`, `sensor get <name>`, and `sensor set <name> <x>:<y>:<z>` |
| Bug report | `$ADB emu avd bugreport` (console help: "generate bug report info"); `$ADB bugreport <path>` writes Android's own report |
| Record and Playback | `$ADB emu screenrecord start <file>.webm`, then `screenrecord stop`; or `$ADB shell screenrecord` on the device |
| Snapshots | `$ADB emu avd snapshot list`, `save <name>`, `load <name>`, and `delete <name>` |
| Google Play | none; the panel only displays a version |
| Settings | the window theme, shortcut routing, and window frame have nothing to replace; a proxy is `-http-proxy` at launch |
| Help | none for the shortcut list; About's values are `$ADB devices` and `"$EMU" -version` |

Confirm a console change from inside Android, since `OK` only means the console
accepted it:

```bash
$ADB emu power capacity 42 && $ADB emu power ac off
$ADB shell dumpsys battery | grep -E "level|AC powered"   # level: 42, AC powered: false
```

What was exercised headless for this file: `power` (read back as above), `gsm call`
(`mCallState=1` in `dumpsys telephony.registry`), `sms send` (the text in
`dumpsys notification --noredact`), `sensor status` and `sensor get`, `finger`, `network status`,
`avd snapshot list`, and both recorders. The other rows come from the console help and
the Android documentation and were not run here; check `$ADB emu help <command>` on your
emulator before relying on one.

Notes on the rows that surprise:

- **Fingerprint** replies `OK` whether or not a fingerprint is enrolled; the touch only
  means something once the device has one and an app is waiting for it.
- **Microphone** has no effect on the harness boot, which passes `-no-audio`.
- **Record and Playback.** The console recorder writes WebM on the host and requires the
  `.webm` extension; `--time-limit` defaults to 180 seconds. Give it an absolute path:
  the Android documentation places a bare file name under the AVD's `console_out/`
  directory, but on emulator 37.3.10 it landed in the emulator process's working
  directory. `adb shell screenrecord` writes MPEG-4 on the device, stops at three
  minutes at most, and records no audio.
- **Snapshots.** The harness boots with `-no-snapshot`, which neither loads nor saves
  one on its own.

## Explicit limits when headless

Nothing replaces these under `-no-window`:

- **Zoom mode, window resize, and minimize.** They never touched the device. The display
  size is the AVD's, and `screencap` returns it whole (1080 x 2400 for the `pixel_6`
  profile in `lifecycle.md`).
- **Mouse gestures on the display.** Taps and swipes are `adb shell input tap` and
  `input swipe`, or a Maestro flow. The `input` usage lists no pinch command; the
  Android console documentation scripts one with `event send`.
- **The Location map: search, saved points, and Routes.** The console's `geo` commands
  are `fix`, `nmea`, and `gnss`; a route is successive fixes that you send yourself.
- **Host keyboard shortcuts**, including Control+M. Send the key event instead.
- **Drag-and-drop install.** Use `adb install` (`apk.md`).
- **`resize-display` and `proxy set`.** Both are console commands, and the Android
  documentation marks each as unsupported or failing in a headless run. Set the proxy
  with `-http-proxy` at launch, and the display size in the AVD.
- **The Google Play, Settings, and Help panels**, apart from the launch flags named in
  the table.

## See also

- `lifecycle.md`: the `-no-window` boot line, the console port behind the serial, and
  `emu kill`.
- `apk.md`: installing without the window.
- **android-emulator-mask-testing**: feeding the camera, which the Camera panel does not
  cover.
