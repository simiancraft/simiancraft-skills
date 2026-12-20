#!/usr/bin/env python3
"""Check statements in skills/android-emulator-harness/references/device-state.md against the
pages and source files its frontmatter cites. Second version: the 31 rows of the first
(00280-2026-12-20-doc-claims-check.py, ids unchanged) plus rows for the three SystemUI
TunerServiceImpl.java files the status bar section's first Limit rests on.

For each row: fetch the page, strip markup, remove all white space from the page and from the
expected sentence, and test that the page contains the sentence ("present") or does not
("absent"). Control rows show the test can fail.
Run: python3 00280-2026-12-20-source-check-v2.py   (network access to the cited hosts is needed)
"""
import base64, html, re, sys, urllib.request

UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) doc-claims-check"}
GS = "https://android.googlesource.com/platform/frameworks/base/+/%s/packages/SystemUI/docs/demo_mode.md"
TUNER = "https://android.googlesource.com/platform/frameworks/base/+/refs/heads/%s/packages/SystemUI/src/com/android/systemui/tuner/TunerServiceImpl.java"
DEMO = GS % "master"
DEMO11 = GS % "android11-release"
T11 = TUNER % "android11-release"
T14 = TUNER % "android14-release"
T16 = TUNER % "android16-release"
DEV = "https://developer.android.com/studio/debug/dev-options"
CONSOLE = "https://developer.android.com/studio/run/emulator-console"
PERM = "https://developer.android.com/develop/sensors-and-location/location/permissions"
DARK = "https://developer.android.com/develop/ui/views/theming/darktheme"
ADDFILES = "https://developer.android.com/studio/run/emulator-install-add-files"
INTENT = "https://developer.android.com/reference/android/content/Intent"
MEDIASTORE = "https://developer.android.com/reference/android/provider/MediaStore"
PRIVACY = "https://developer.android.com/about/versions/10/privacy/changes"
PASTE = "https://docs.maestro.dev/reference/commands-available/pastetext"
SETCLIP = "https://docs.maestro.dev/reference/commands-available/setclipboard"
COPYFROM = "https://docs.maestro.dev/reference/commands-available/copytextfrom"

# (id, statement in device-state.md, page, "present" | "absent", sentence)
ROWS = [
 ("demo-1", "sysui_demo_allowed must be 1", DEMO, "present", "adb shell settings put global sysui_demo_allowed 1"),
 ("demo-2", "the broadcast action", DEMO, "present", "adb shell am broadcast -a com.android.systemui.demo -e command enter"),
 ("demo-3", "hhmm is four digits", DEMO, "present", "Sets the time in hh:mm"),
 ("demo-4", "fully true marks the network as fully connected", DEMO, "present", "Sets MCS state to fully connected"),
 ("demo-5", "battery level and plugged", DEMO, "present", "Sets charging state"),
 ("demo-6", "notifications visible false", DEMO, "present", "to hide the notification icons, any other value to show"),
 ("demo-7", "datatype values", DEMO, "present", "```1x```, ```3g```, ```4g```, ```e```, ```g```, ```h```, ```lte```, ```roam```, any other value to hide"),
 ("demo-8", "the current table has a satellite row", DEMO, "present", "```satellite```"),
 ("demo-9", "the current table has a hotspot row", DEMO, "present", "```hotspot```"),
 ("demo-10", "the Android 11 branch's copy lacks the satellite row", DEMO11, "absent", "satellite"),
 ("demo-11", "the Android 11 branch's copy lacks the hotspot row", DEMO11, "absent", "hotspot"),
 ("demo-12", "adb demo mode commands verified only on Nexus and Pixel", DEV, "present", "They're only verified to work on Nexus and Pixel devices."),
 ("geo-1", "geo fix argument order: longitude, then latitude", CONSOLE, "present", "geo fix longitude latitude [altitude] [satellites] [velocity]"),
 ("geo-2", "satellites 1 to 12, altitude in meters, velocity in knots", CONSOLE, "present", "Use a number from 1 to 12 to specify the number of satellites to use to determine the position, and specify altitude in meters and velocity in knots."),
 ("geo-3", "the fix is supplied to apps through their location listeners", CONSOLE, "present", "This provider responds to location listeners set by apps and supplies the location to the LocationManager."),
 ("geo-4", "the app holds a location permission", PERM, "present", "Your app can receive locations at this level of accuracy when you declare the ACCESS_FINE_LOCATION permission."),
 ("dark-1", "dark theme from Android 10 (API level 29)", DARK, "present", "Dark theme is available in Android 10 (API level 29) and higher."),
 ("dark-2", "an app follows the mode only when its theme supports dark theme (DayNight)", DARK, "present", "This ties the app's main theme to the system-controlled night mode flags and gives the app a default dark theme when it is enabled."),
 ("media-1", "dragging a file onto the emulator screen lands it in /sdcard/Download/", ADDFILES, "present", "To add a file to the emulated device, drag the file onto the emulator screen. The file is placed in the /sdcard/Download/ directory."),
 ("media-2", "the scan broadcast is deprecated since API level 29", INTENT, "present", "ACTION_MEDIA_SCANNER_SCAN_FILE This constant was deprecated in API level 29."),
 ("media-3", "the cited anchor exists in the Intent page", INTENT, "raw-present", 'id="ACTION_MEDIA_SCANNER_SCAN_FILE"'),
 ("media-4", "the public MediaStore reference does not list scan_file", MEDIASTORE, "absent", "scan_file"),
 ("media-5", "the public MediaStore reference does not list scan_volume", MEDIASTORE, "absent", "scan_volume"),
 ("clip-1", "Android 10 and higher restrict clipboard reads to the focused app and the default input method", PRIVACY, "present", "Unless your app is the default input method editor (IME) or is the app that currently has focus, your app cannot access clipboard data on Android 10 or higher."),
 ("clip-2", "pasteText neither reads nor writes the system clipboard", PASTE, "present", "It does not read from or write to the system clipboard."),
 ("clip-3", "copyTextFrom uses Maestro's own clipboard", PASTE, "present", "Internal clipboard : Stores text captured by Maestro commands, such as copyTextFrom"),
 ("clip-4", "setClipboard uses Maestro's own in-memory clipboard", SETCLIP, "present", "The setClipboard command sets a specified text string to Maestro's in-memory clipboard."),
 ("clip-5", "the copyTextFrom page resolves and describes pasting the copied text", COPYFROM, "present", "Use the pasteText command to immediately insert the content into a focused field."),
 ("control-1", "control: a true sentence is found", DARK, "present", "Dark theme is available in Android 10 (API level 29) and higher."),
 ("control-2", "control: one number changed must not be found", DARK, "absent", "Dark theme is available in Android 10 (API level 28) and higher."),
 ("control-3", "control: a true sentence on the wrong page must not be found", CONSOLE, "absent", "Dark theme is available in Android 10 (API level 29) and higher."),
 # --- added in this version: the tuner service source, one group per cited branch ---
 ("tuner11-1", "the current tuner version is 4", T11, "present", "private static final int CURRENT_TUNER_VERSION = 4;"),
 ("tuner11-2", "upgradeTuner runs when the stored tuner version is not the current one", T11, "present", "if (getValue(TUNER_VERSION, 0) != CURRENT_TUNER_VERSION) { upgradeTuner(getValue(TUNER_VERSION, 0), CURRENT_TUNER_VERSION, mainHandler); }"),
 ("tuner11-3", "upgradeTuner schedules clearAllFromUser five seconds later, when the stored version is below 4", T11, "present", "if (oldVersion < 4) { // Delay this so that we can wait for everything to be registered first. final int user = mCurrentUser; mainHandler.postDelayed( () -> clearAllFromUser(user), 5000); } setValue(TUNER_VERSION, newVersion);"),
 ("tuner11-4", "Android 11 branch: it writes null to the demo allow setting", T11, "present", "Settings.Global.putString(mContentResolver, DemoMode.DEMO_MODE_ALLOWED, null);"),
 ("tuner11-5", "Android 11 branch: it broadcasts the demo exit command", T11, "present", "intent.putExtra(DemoMode.EXTRA_COMMAND, DemoMode.COMMAND_EXIT); mContext.sendBroadcast(intent);"),
 ("tuner14-1", "the current tuner version is 4", T14, "present", "private static final int CURRENT_TUNER_VERSION = 4;"),
 ("tuner14-2", "upgradeTuner runs when the stored tuner version is not the current one", T14, "present", "if (getValue(TUNER_VERSION, 0) != CURRENT_TUNER_VERSION) { upgradeTuner(getValue(TUNER_VERSION, 0), CURRENT_TUNER_VERSION, mainHandler); }"),
 ("tuner14-3", "upgradeTuner schedules clearAllFromUser five seconds later, when the stored version is below 4", T14, "present", "if (oldVersion < 4) { // Delay this so that we can wait for everything to be registered first. final int user = mCurrentUser; mainHandler.postDelayed( () -> clearAllFromUser(user), 5000); } setValue(TUNER_VERSION, newVersion);"),
 ("tuner14-4", "Android 14 branch: it calls requestFinishDemoMode and requestSetDemoModeAllowed(false)", T14, "present", "mDemoModeController.requestFinishDemoMode(); mDemoModeController.requestSetDemoModeAllowed(false);"),
 ("tuner16-1", "the current tuner version is 4", T16, "present", "private static final int CURRENT_TUNER_VERSION = 4;"),
 ("tuner16-2", "upgradeTuner runs when the stored tuner version is not the current one", T16, "present", "if (getValue(TUNER_VERSION, 0) != CURRENT_TUNER_VERSION) { upgradeTuner(getValue(TUNER_VERSION, 0), CURRENT_TUNER_VERSION, mainHandler); }"),
 ("tuner16-3", "upgradeTuner schedules clearAllFromUser five seconds later, when the stored version is below 4", T16, "present", "if (oldVersion < 4) { // Delay this so that we can wait for everything to be registered first. final int user = mCurrentUser; mainHandler.postDelayed( () -> clearAllFromUser(user), 5000); } setValue(TUNER_VERSION, newVersion);"),
 ("tuner16-4", "Android 16 branch: as on the Android 14 branch", T16, "present", "mDemoModeController.requestFinishDemoMode(); mDemoModeController.requestSetDemoModeAllowed(false);"),
 ("control-4", "control: the Android 14 call must not be found on the Android 11 branch", T11, "absent", "requestSetDemoModeAllowed(false)"),
 ("control-5", "control: a changed delay must not be found", T14, "absent", "() -> clearAllFromUser(user), 6000);"),
]

cache = {}
def fetch(url):
    if url not in cache:
        if "googlesource.com" in url:
            with urllib.request.urlopen(urllib.request.Request(url + "?format=TEXT", headers=UA), timeout=60) as r:
                status, raw = r.status, base64.b64decode(r.read()).decode("utf-8", "replace")
            text = raw
        else:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                status, raw = r.status, r.read().decode("utf-8", "replace")
            text = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", raw)
            text = html.unescape(re.sub(r"(?s)<[^>]+>", " ", text))
        cache[url] = (status, raw, text)
    return cache[url]

def squash(s):
    return re.sub(r"\s+", "", s).replace("\u2019", "'")

bad = 0
for rid, statement, url, mode, sentence in ROWS:
    status, raw, text = fetch(url)
    hay = raw if mode == "raw-present" else squash(text)
    needle = sentence if mode == "raw-present" else squash(sentence)
    found = needle in hay
    ok = found if mode in ("present", "raw-present") else not found
    bad += 0 if ok else 1
    print(f"{'ok  ' if ok else 'FAIL'} {rid:10} HTTP {status} expected {mode:11} found={str(found):5} | {statement}")
    print(f"       {url}")
    print(f"       sentence: {sentence}")
print()
print(f"{len(ROWS)} rows, {bad} not as expected, {len(cache)} pages fetched")

# The lines of each tuner file that the first Limit describes, printed with their line numbers,
# so a reader sees the code and not only a match.
print()
print("## The cited lines of each TunerServiceImpl.java, as fetched")
for label, url in (("android11-release", T11), ("android14-release", T14), ("android16-release", T16)):
    _, raw, _ = fetch(url)
    lines = raw.split("\n")
    print(f"\n### {label}: {url}")
    keys = ("CURRENT_TUNER_VERSION", "upgradeTuner(", "oldVersion <", "postDelayed", "clearAllFromUser", "5000",
            "DEMO_MODE_ALLOWED", "COMMAND_EXIT", "requestFinishDemoMode", "requestSetDemoModeAllowed", "TUNER_VERSION,")
    for n, line in enumerate(lines, 1):
        if any(k in line for k in keys):
            print(f"{n:4}: {line.rstrip()}")
sys.exit(1 if bad else 0)
