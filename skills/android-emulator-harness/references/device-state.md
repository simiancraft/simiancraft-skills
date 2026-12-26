---
title: Device state and content
summary: put a booted emulator into a known state by command (a fixed status bar, a GPS fix, dark mode, seeded media, and the clipboard), with the check that shows each one took and the cases that have no supported command
status: complete
sources:
  - "adb help (emu COMMAND, push, shell, exec-out); adb emu help, adb emu help geo, and adb emu help geo fix (the emulator console's own usage, read through adb)"
  - "adb shell cmd uimode help, cmd location help, content (usage), input (usage), and cmd clipboard help, each read on the API 30, 34, and 36 google_apis images"
  - "Output of the commands in this file on those three images, booted with -no-window under emulator 37.3.10 and platform-tools 37.0.3: settings get, am get-config, dumpsys location, dumpsys activity service com.android.systemui, dumpsys battery, dumpsys window, wm density, content query, uiautomator dump, and screenshots from adb exec-out screencap -p"
  - "The status bar commands again on the first boot of newly created pixel_6 AVDs (9 on API 30, 7 on API 34, 8 on API 36; host and device zone America/Chicago), all but three of the API 30 AVDs then rebooted once with adb reboot; the counts in that section's Limits are from these"
  - "emulator -help and -help-all (neither lists a clipboard option)"
  - "maestro --version (2.14.0) and a two-step setClipboard, pasteText flow run against the API 34 image"
  - https://android.googlesource.com/platform/frameworks/base/+/master/packages/SystemUI/docs/demo_mode.md (the demo mode protocol; the allow setting, the broadcast action, and the command table)
  - https://developer.android.com/studio/debug/dev-options (System UI demo mode; the adb demo mode commands are verified only on Nexus and Pixel devices)
  - https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android11-release/packages/SystemUI/src/com/android/systemui/tuner/TunerServiceImpl.java (upgradeTuner posts clearAllFromUser with a 5000 ms delay; it writes null to the demo allow setting and broadcasts the demo exit command)
  - https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android14-release/packages/SystemUI/src/com/android/systemui/tuner/TunerServiceImpl.java (the same delayed clearAllFromUser; it calls requestFinishDemoMode and requestSetDemoModeAllowed(false))
  - https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android16-release/packages/SystemUI/src/com/android/systemui/tuner/TunerServiceImpl.java (as on the Android 14 branch)
  - https://developer.android.com/studio/run/emulator-console (geo fix argument order; the fix is supplied to apps through their location listeners)
  - https://developer.android.com/develop/sensors-and-location/location/permissions (an app receives location only with ACCESS_COARSE_LOCATION or ACCESS_FINE_LOCATION)
  - https://developer.android.com/develop/ui/views/theming/darktheme (dark theme from Android 10, API level 29; DayNight themes)
  - https://developer.android.com/studio/run/emulator-install-add-files (dragging a file onto the emulator screen)
  - https://developer.android.com/reference/android/content/Intent#ACTION_MEDIA_SCANNER_SCAN_FILE (deprecated in API level 29)
  - https://developer.android.com/reference/android/provider/MediaStore (the public reference; it lists neither scan_file nor scan_volume)
  - https://developer.android.com/about/versions/10/privacy/changes (clipboard reads limited to the focused app and the default input method)
  - https://docs.maestro.dev/reference/commands-available/pastetext (Maestro's internal clipboard versus the system clipboard)
  - https://docs.maestro.dev/reference/commands-available/setclipboard
  - https://docs.maestro.dev/reference/commands-available/copytextfrom
---

# Device state and content

Reference for **android-emulator-harness**. A flow often needs the device in a known state
before it is driven: a fixed status bar for a clean screenshot, a GPS coordinate, dark
mode, a photo to pick, text to paste. Each section gives the command, what must be true
first, how to recognize that it took, and where it stops working.

Every command uses `$ADB` from the block in `prerequisites.md` and needs a booted emulator
(`lifecycle.md`). Add `-s emulator-<port>` when more than one device is attached. None of
them goes through the emulator window, and all of them were run under `-no-window`.

**What this was checked on.** The API 30 (`google_apis`, `x86`), API 34, and API 36
(`google_apis`, `x86_64`) images under emulator 37.3.10. "All three" below means those
three. Other API levels, other image flavors, and physical devices were not checked;
each section names the help command to re-run on the device you have.

## Status bar (SystemUI demo mode)

```bash
$ADB shell settings put global sysui_demo_allowed 1    # the broadcasts are ignored without this
demo() { $ADB shell am broadcast -a com.android.systemui.demo -e command "$@" > /dev/null; }
demo enter
demo clock -e hhmm 0941
demo battery -e level 100 -e plugged false
demo network -e wifi show -e level 4 -e fully true
demo network -e mobile show -e datatype lte -e level 4
demo notifications -e visible false
# ... take the screenshots ...
demo exit                                              # back to the system-driven bar
```

The protocol (the setting, the broadcast action, and the full command table) is the
SystemUI `demo_mode.md` in the sources. `hhmm` is four digits; `fully true` marks the
network as fully connected, and without it API 34 and 36 drew a `!` badge on the wifi icon.

- **Prerequisite.** `sysui_demo_allowed` must read `1` when the broadcasts are sent. Until
  it is set it reads `null` (API 30, and API 34 and 36 at the moment a first boot
  completes) or `0` (API 34 and 36 after that), and a broadcast sent then changes nothing.
  Read it back with `$ADB shell settings get global sysui_demo_allowed` before the
  screenshots, because a first boot resets it (the first Limit). Written 45 seconds or
  more after boot, it stayed and it survived `$ADB reboot`.
- **Recognize it.** Take a screenshot (`$ADB exec-out screencap -p > shot.png`) and read
  its top strip: the clock shows the `hhmm` that was sent (`9:41` here), the battery is
  full with no charging bolt, and the notification icons are gone. That is what all three
  drew when the block was sent 45 seconds or more after `sys.boot_completed` read `1`, on
  a boot after the AVD's first. The first four Limits are the cases where the strip showed
  something else: three on the first boot of a new AVD, none of which recurred after one
  `$ADB reboot`, and one that is not tied to the first boot. `am broadcast` prints
  `Broadcast completed: result=0` whether or not the bar changed, so it is not a signal.
  On API 34 and 36,
  `$ADB shell dumpsys activity service com.android.systemui | grep -E "isInDemoMode|isDemoModeAllowed"`
  prints both flags, each `true` once the block is in. They report the mode, not the
  drawing: both read `true` under a clipped bar. The API 30 dump has no such lines, so
  the screenshot is the only check there.
- **Limits.**
  - **The first boot of a new AVD resets the setting.** Written in the first seconds
    after `sys.boot_completed` first read `1`, it was back to `null` (API 30) or `0`
    (API 34 and 36) when read again later, on 13 of 14 new AVDs; on the nine where it was
    read every two seconds, it read `1` at two seconds and was reset at four. A block sent
    once in those seconds was replaced by the system clock within 23 seconds, or never
    drew the clock (6 of 6), and on API 34 sending it again changed nothing
    while the setting read `0`. The SystemUI tuner service source in the sources has such
    a reset: when the stored tuner version is not the current one, `upgradeTuner`
    schedules `clearAllFromUser` five seconds later, and that clears the setting and
    exits demo mode. Written 45 seconds or more after boot, the setting stayed (14 of
    14), and a second boot did not reset it (9 of 9). When it does not read `1`: write it
    again, `demo exit`, and send the block again.
  - **API 36 can draw the bar clipped on a first boot.** On 5 of 8 new API 36 AVDs
    (`pixel_6`) the status bar window was 63 px tall, not 128 px, for as long as the first
    boot was watched (one to three minutes), with and without demo mode. Only the top edge
    of the clock and icons is in the screenshot, so the strip cannot be read.
    `$ADB shell dumpsys window | grep -m1 -o 'type=statusBars frame=[^ ]*'` prints
    `type=statusBars frame=[0,0][1080,63]` when it is clipped and `[0,0][1080,128]` when
    it is not. `$ADB reboot` cleared it on the 2 AVDs rebooted while clipped, and all 8
    printed 128 on their second boot. `$ADB shell wm density 400` then
    `$ADB shell wm density reset` cleared it with no reboot on the 3 clipped AVDs where
    it was tried; the bar then drew three mobile icons and no wifi icon (5 of 5), so
    follow that with `demo exit` and the block. API 34 also printed 63 as a first boot
    completed (4 of 4 read then) and 128 within 40 seconds (7 of 7). The API 30 dump has
    no such line.
  - **API 30 can draw the demo clock hours off on a first boot.** On 2 of 9 new API 30
    AVDs, `hhmm 0941` drew `3:41` and `hhmm 1200` drew `6:00`, while the system clock,
    seen after `demo exit`, was right. The device zone was America/Chicago (UTC-6), so
    the error equals the UTC offset; the cause was not established. After `$ADB reboot`
    both AVDs drew `9:41`. Only the screenshot shows it.
  - **The first seconds of a later boot, and stray icons.** On a second boot, one API 34
    block sent three seconds after `sys.boot_completed` read `1` was drawn and then
    replaced by the system bar within ten seconds (1 of 4 blocks sent that early). API 34
    and 36 sometimes drew two wifi icons, once from a block sent 45 seconds into a second
    boot. Twice, a block sent again without `demo exit`, after the system bar had replaced
    the first one, drew no mobile icon. `demo exit` followed by the whole block drew the
    strip as sent in each of the four cases where that was tried.
  - It changes what the bar draws and nothing else: `$ADB shell date` and
    `$ADB shell dumpsys battery` still report the real time and level.
  - The icons vary by release. With the block above, API 30 and 34 drew `LTE`; API 36
    drew `3G` for `datatype` `lte`, `4g`, and `none` alike. Read the screenshot, not the
    command.
  - The command table is per source tree: the current one has `satellite` and `hotspot`
    rows that the Android 11 branch's copy lacks.
  - Android's developer-options page says the adb demo mode commands are verified only on
    Nexus and Pixel devices and might not work on others.

## Location (`geo fix`)

```bash
$ADB emu geo fix 2.2945 48.8584 35     # LONGITUDE first, then latitude; then optional altitude in meters
```

`adb emu <command>` sends one emulator console command; `$ADB emu help geo fix` prints the
usage: `geo fix <longitude> <latitude> [<altitude> [<satellites> [<velocity>]]]`, with
satellites 1 to 12 and velocity in knots.

- **Prerequisites.** Three things; an app sees the fix only with all of them:
  - Location is on: `$ADB shell settings get secure location_mode` is not `0` (it is `3`
    on a fresh image). Turn it on with `$ADB shell cmd location set-location-enabled true`.
  - The app holds a location permission (Android's location permissions page):
    `$ADB shell pm grant <package> android.permission.ACCESS_FINE_LOCATION`.
  - Something on the device is requesting location. The console documentation says the
    fix is supplied to apps through their location listeners; with no listener, nothing
    records it.
- **Recognize it.** The console answers `OK`, or `KO: ...` for bad input
  (`KO: not enough arguments`, or
  `KO: invalid longitude value. Should be in [-180,+180] range`). `OK` only means the
  console took the command. The device-side check is

  ```bash
  $ADB shell dumpsys location | sed -n '/gps provider:/,/enabled=/p' | grep "last location="
  ```

  which prints `last location=Location[gps 48.858400,2.294500 ... alt=35.0 ...]` (latitude
  first here, the reverse of the command) within a few seconds once an app is listening.
- **Limits.**
  - With no app requesting location, the check still printed `last location=null` after
    an `OK` on all three. Send the fix once the app under test is on the screen that asks
    for location, or send it again then.
  - With location switched off, the console still answers `OK` and `last location` stays
    `null`.
  - One command is one point. The console also lists `geo nmea` and `geo gnss` for raw
    sentences; neither was exercised here.
  - On API 30, `cmd location` has `set-location-enabled` but no `is-location-enabled`;
    read `location_mode` instead.

## Dark mode

```bash
$ADB shell cmd uimode night yes    # or no, or auto; with no argument it prints the current mode
```

- **Prerequisite.** None beyond a booted device. `$ADB shell cmd uimode help` lists the
  modes the image accepts.
- **Recognize it.** `$ADB shell cmd uimode night` prints `Night mode: yes`, and the system
  configuration carries the `night` qualifier in place of `notnight`:

  ```bash
  $ADB shell am get-config | grep -m1 '^config:' | grep -o -E '(not)?night'
  ```

  For the app itself, take a screenshot and look.
- **The `settings` route applies at boot, not live.** `cmd uimode night yes` stores `2` in
  the secure setting `ui_night_mode`, and `no` stores `1`. Writing the setting directly
  (`$ADB shell settings put secure ui_night_mode 2`) changed neither `cmd uimode night`
  nor the configuration on any of the three; after `$ADB reboot` the device came up in
  night mode. Use `cmd uimode` to switch a running device, and the setting only when the
  mode must already be in place at the next boot.
- **Limits.**
  - The mode list differs by release: API 30 accepts `yes|no|auto|custom`; API 34 and 36
    accept `yes|no|auto|custom_schedule|custom_bedtime`. Any other word prints
    `Error: mode must be ...` and exits 255.
  - Android documents dark theme from Android 10 (API level 29). `cmd uimode` was not
    checked below API 30.
  - This sets the system mode. An app follows it only when its theme supports dark theme
    (the DayNight themes in Android's dark theme documentation), so `Night mode: yes` with
    an unchanged app screenshot is a finding about the app, not a failed command.

## Seed media

```bash
$ADB push photo.jpg /sdcard/Pictures/photo.jpg
$ADB shell content call --uri content://media --method scan_file \
  --arg /storage/emulated/0/Pictures/photo.jpg
```

Use `/sdcard/Movies/` for video. The push alone is not enough, and the scan must be given
the `/storage/emulated/0/` path, not the `/sdcard` alias; both are explained under Limits.

- **Prerequisite.** A file on the host. This puts the file in the device's media library;
  it grants the app under test nothing.
- **Recognize it.** Query the MediaStore:

  ```bash
  $ADB shell content query --uri content://media/external/images/media \
    --projection _display_name:relative_path:_size:width
  ```

  prints one row per image, with the byte count and pixel width filled:
  `Row: 0 _display_name=photo.jpg, relative_path=Pictures/, _size=20229, width=640`.
  For video, query `content://media/external/video/media` and project `duration`.
  `No result found.` means no row.
- **Limits.**
  - A push into shared storage creates the row at once, but as a stub: `_size`, `width`,
    `height`, and `duration` read `NULL`, and still did 15 seconds later on all three. The
    scan fills them within about a second.
  - `scan_file` with the `/sdcard/...` path filled nothing on API 30 and 34 (it worked on
    API 36), and answered
    `Result: Bundle[{android.intent.extra.STREAM=null}]`.
    A `STREAM=null` result means the file was not scanned.
  - Two other triggers filled the row on all three. One rescans the whole volume:
    `$ADB shell content call --uri content://media --method scan_volume --arg external_primary`.
    The other is a broadcast that Android marks deprecated since API level 29, and that
    did nothing on API 30 when given a `file:///sdcard/...` URI:
    `$ADB shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///storage/emulated/0/Pictures/photo.jpg`.
  - `scan_file` and `scan_volume` are method names the installed media provider answers;
    the public `MediaStore` reference does not list them. Re-check them on an API level
    outside the three above.
  - A file pushed outside shared storage (`/data/local/tmp`, for one) gets no row.
  - `$ADB shell rm` of the file removed its row on all three.
  - The documented windowed route, dragging a file onto the emulator screen (it lands in
    `/sdcard/Download/`), needs the window; under `-no-window`, push.

## Clipboard

There is no command that sets or reads the device clipboard from the host. On all three,
`$ADB shell cmd clipboard help` prints `No shell command implementation.`,
`$ADB shell dumpsys clipboard` prints nothing, `$ADB emu help` lists no clipboard command,
and `emulator -help` lists no clipboard option. Android 10 and higher also restrict
clipboard reads to the focused app and the default input method. What is left goes
through a focused text field:

```bash
$ADB shell input text 'seed-text'               # type into the focused field; no clipboard involved
$ADB shell input keycombination CTRL_LEFT A     # select all in the focused field (API 34 and 36)
$ADB shell input keyevent KEYCODE_COPY          # focused selection -> device clipboard
$ADB shell input keyevent KEYCODE_PASTE         # device clipboard -> focused field
```

- **Prerequisite.** A focused text field, and for a copy, a selection in it.
- **Recognize it.** Read the field's text back from the view hierarchy
  (`$MAESTRO hierarchy`, or `$ADB shell uiautomator dump`): after `KEYCODE_PASTE` it holds
  the copied text. A clip copied this way on API 34 was still pasted after the copying app
  was force-stopped, so it is the device clipboard, not app state. That makes
  `KEYCODE_PASTE` into a field the way to see what an app's own copy button wrote; that
  use follows from the above and was not itself run against an app's button.
- **Limits.**
  - API 30's `input` has no `keycombination` (`$ADB shell input` prints the usage). There,
    a long press on the text (`$ADB shell input swipe <x> <y> <x> <y> 900`, with the point
    taken from the field's bounds) selected a word, and `KEYCODE_COPY` then
    `KEYCODE_PASTE` worked from that.
  - Maestro's `setClipboard`, `copyTextFrom`, and `pasteText` use Maestro's own in-memory
    clipboard; its documentation says `pasteText` neither reads nor writes the system
    clipboard. With Maestro 2.14.0 on API 34, `setClipboard` then `pasteText` entered the
    text, and a device `KEYCODE_PASTE` afterwards still pasted the earlier device clip.
    They enter text; they do not show that an app wrote the clipboard.
  - These were checked against a platform `EditText`. A field that draws itself and
    ignores key events was not checked.

## See also

- `prerequisites.md`: the variable block (`$ADB`, `$MAESTRO`) every command here assumes.
- `lifecycle.md`: booting the emulator, its `emulator-<port>` serial, and teardown.
- **android-emulator-mask-testing**: a camera feed, which is a different input from the
  seeded media above.
