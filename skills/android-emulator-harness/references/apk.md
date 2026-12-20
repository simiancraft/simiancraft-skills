---
title: APK acquisition and first launch
summary: get an APK from a local Gradle build or an EAS artifact, pin down which build it is, find its package, install it with its permissions, dispatch the launcher, and read the landing activity
status: complete
sources:
  - "adb help (install and its -r and -g flags, -s SERIAL) and adb install output on a booted emulator"
  - "aapt2 dump (the badging, packagename, and permissions subcommands) and their output on a built APK"
  - "adb shell pm help (path, list packages, grant, revoke, resolve-activity) and adb shell am help (start -W, -n, force-stop), read on a booted emulator"
  - "adb shell monkey, dumpsys package, and dumpsys activity activities output on booted emulators (API 34 x86_64 and API 30 x86)"
  - "eas build:list, build:view, build:download, and build:run --help (eas-cli 28.5.0), and that eas-cli's run/android/emulator.js (which emulator build:run picks and the adb commands it issues)"
  - https://developer.android.com/build/building-cmdline (assembleDebug, installDebug, the output directory, debug and release signing)
  - https://developer.android.com/tools/adb (install, the package manager and activity manager commands)
  - https://developer.android.com/tools/aapt2 (the dump subcommands)
  - https://developer.android.com/studio/test/other-testing-tools/monkey (the -p and -c constraints)
  - https://docs.expo.dev/build-reference/apk/ (EAS builds an AAB by default; the profile settings that produce an APK; eas build:run)
  - https://developer.android.com/guide/topics/permissions/overview (runtime permissions and the system prompt)
  - https://docs.expo.dev/build-reference/android-builds/ (the Gradle project sits in the android directory of an Expo project)
  - https://reactnative.dev/docs/signed-apk-android (the android directory of a React Native project)
  - https://docs.expo.dev/mcp/ (the build_list and build_info tools)
---

# APK acquisition and first launch

Reference for **android-emulator-harness**. It covers the install step: from no APK to the
app's launcher activity in the foreground of a booted emulator. Every command uses `$SDK`
and `$ADB` from the harness's environment block (the one that resolves the binaries); run
that block first. The tools' own help is the authority (`"$ADB" help`,
`"$ADB" shell pm help`, `"$ADB" shell am help`, `eas build:run --help`); it ships with
what you have installed, so re-run it to confirm anything below.

With more than one device attached, name the target on every adb command:
`"$ADB" -s <serial> ...`, with the serial from `"$ADB" devices`.

## Get an APK

An emulator installs an APK, not an app bundle (AAB). There are two places to get one.

### A local Gradle build

Run Gradle from the Android project root, the directory that holds the `gradlew` wrapper.
In an Expo or React Native project that is the `android/` directory, not the repository
root.

```bash
./gradlew assembleDebug                                    # build the debug variant
find . -path '*/build/outputs/apk/*' -name '*.apk'         # where the APKs landed
```

- `assembleDebug` writes `<module>-debug.apk` under `<module>/build/outputs/apk/`. It is
  already signed with the debug key, so it installs as is.
- `Debug` in the task name is the build variant; swap it for another (`assembleRelease`, or
  a flavor variant). A release build must be signed with your own key before a device
  accepts it, so `assembleRelease` gives an installable APK only when the project
  configures release signing.
- `./gradlew installDebug` builds and installs on the running emulator in one step. Use
  it when you do not need the APK file afterward, then pick up at "Find the package".

### An EAS artifact

`eas` is the EAS CLI (the `eas-cli` package); when it is not on PATH, run it through your
package runner (`bunx eas-cli build:list ...`).

- **The build must be an APK.** EAS builds an AAB for Android by default, and an AAB
  cannot be installed directly. A build profile produces an APK when it sets
  `developmentClient: true`, `distribution: "internal"`, `android.buildType: "apk"`, or an
  `android.gradleCommand` that assembles an APK.
- **Find the build.** `eas build:list -p android --status finished --json --non-interactive`
  prints the project's builds; `--git-commit-hash <sha>` and `--build-profile <name>`
  narrow the list. A host with the Expo MCP server can list builds with its `build_list`
  tool instead.
- **Download only.** `eas build:download --build-id <id>` fetches the application archive
  and prints `Build downloaded to <path>`; with `--json` it prints the path as
  `{"path": "..."}`. Install that file yourself, as below.
- **Download, install, and launch.** `eas build:run -p android --latest` (or `--id <id>`)
  downloads the build, installs it on the running emulator, and starts its launcher
  activity. Three limits follow from how it does that: it installs with
  `adb install -r -d`, so runtime permissions are **not** granted; it uses the first
  running emulator adb reports, with no flag to choose another (`--simulator` is iOS
  only); and with no emulator running it prompts for an AVD to boot, which blocks an
  unattended run. When any of these matters, download and install yourself.

## Know which build you have

Establish this BEFORE diagnosing anything; a stale binary under fresh source is a common
false bug.

```bash
AAPT2="$(ls "$SDK"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -1)"   # newest installed build-tools
"$AAPT2" dump badging app.apk | grep -E "^(package|launchable-activity):"
# package: name='com.example.app' versionCode='1' versionName='1.0' ...
# launchable-activity: name='com.example.app.MainActivity' ...
sha256sum app.apk                      # pin the exact file in your notes
```

- **The source commit.** For an EAS build, read the build's record
  (`eas build:view <id> --json`, or the `build:list` entry) and compare its git commit
  hash with the commit you mean to test. For a local build, the commit is the tree you
  built from; note it, and note whether the tree was dirty.
- **The file.** The `package:` line carries the package name, `versionCode`, and
  `versionName`.
- **What is installed.** After the install, the device reports the same fields plus when
  it last took an install:
  ```bash
  "$ADB" shell dumpsys package "$PKG" | grep -E "versionCode|versionName|lastUpdateTime"
  ```
  `lastUpdateTime` is the device's clock at its last install of the package; if it
  predates your install command, the device still holds an earlier binary.

## Find the package

Everything after the install addresses the app by its package name. Read it from the APK:

```bash
PKG="$("$AAPT2" dump packagename app.apk)"
```

`aapt2` ships with the SDK build-tools. With no APK file at hand (the build went in through
`eas build:run` or `installDebug`), ask the device instead:
`"$ADB" shell pm list packages <text>` prints every installed package whose name contains
`<text>`.

## Install

```bash
"$ADB" install -r -g app.apk        # prints Success and exits 0
"$ADB" shell pm path "$PKG"         # package:/data/app/.../base.apk
```

- `-r` replaces an installed copy of the app.
- `-g` grants all runtime permissions at install time (next section).
- `pm path` is the confirmation: it prints the installed APK's path and exits 0, or
  prints nothing and exits 1 when the package is not installed.
- A refused install prints `Failure [INSTALL_FAILED_<REASON>]` and exits 1. One reason
  worth knowing before you pick an emulator image: `INSTALL_FAILED_NO_MATCHING_ABIS`, when
  none of the ABIs on the APK's `native-code:` line (`"$AAPT2" dump badging app.apk`) is
  in the device's `"$ADB" shell getprop ro.product.cpu.abilist`.

## Permission grants

A runtime permission (camera, microphone, location, and the like) raises a system prompt
when the app requests it, which stalls an unattended flow unless the permission is
already granted.

- **All at once, at install:** `-g` on `adb install`.
- **One at a time, any time after:**
  ```bash
  "$ADB" shell pm grant "$PKG" android.permission.CAMERA
  "$ADB" shell pm revoke "$PKG" android.permission.CAMERA
  ```
  `pm grant` and `pm revoke` accept only runtime permissions that the app's manifest
  declares; anything else fails with a `SecurityException` (`is not a changeable
  permission type` for an install-time permission such as `INTERNET`, `has not requested
  permission` for one the manifest lacks). This is the route for a build that
  `eas build:run` installed.
- **What the manifest declares:** `"$AAPT2" dump permissions app.apk`.
- **What is granted now:**
  ```bash
  "$ADB" shell dumpsys package "$PKG" | grep "granted="
  # android.permission.CAMERA: granted=true, flags=[ ... ]
  ```

Granting up front means the prompt never appears, so the app's own request path goes
unexercised. When the prompt is itself under test, install without `-g` and drive the
dialog.

## Launch

Dispatch the launcher intent; this starts whatever activity the app registers as its
launcher, so you do not need the activity's name:

```bash
"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1
```

`-p` confines the Monkey to the package and `-c` to activities in the LAUNCHER category;
the trailing `1` is the event count. Success ends with `Events injected: 1` and exit 0.
A package that is not installed, or has no launcher activity, ends with
`** No activities found to run, monkey aborted.` and a nonzero exit.

To start the activity by name instead (for example, a cold start you can time):

```bash
"$ADB" shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER "$PKG"
# last line: com.example.app/.MainActivity    ("No activity found" when there is none)
"$ADB" shell am force-stop "$PKG"                         # only if you want a cold start
"$ADB" shell am start -W -n com.example.app/.MainActivity # -W waits; prints Status: ok, LaunchState, and TotalTime
```

## Hand off at the landing activity

`monkey` returns when its event is injected, which is before the app finishes starting.
Read what is in the foreground, and gate on it, not on a sleep:

```bash
for i in $(seq 1 30); do
  "$ADB" shell dumpsys activity activities | grep ResumedActivity | grep -q "$PKG/" && break
  sleep 1
done
"$ADB" shell dumpsys activity activities | grep ResumedActivity
#   topResumedActivity=ActivityRecord{... u0 com.example.app/.MainActivity t8}
#   ResumedActivity: ActivityRecord{... u0 com.example.app/.MainActivity t8}
```

Grep for `ResumedActivity`, not a longer key: the `ResumedActivity:` line is present on
both images this was read on (API 34 and API 30), while the other matching line reads
`topResumedActivity=` on API 34 and `mResumedActivity:` on API 30, so a grep for
`topResumedActivity` prints nothing on the older image.

- **The line names your package.** The app reached the foreground. The activity it names
  decides the next step; that decision is the launch-type fork in the harness `SKILL.md`,
  which takes over from here.
- **The line names something else** (the home screen's launcher activity, or another
  package). The app did not reach the foreground. Re-read the launch command's output,
  then run the harness's logcat gate for a crash at startup before going further.

## See also

- The harness `SKILL.md`: the launch-type fork, the developer menu, and login, which
  follow the landing activity.
- **android-emulator-mask-testing**: checks the APK's native libraries against the
  emulator image before installing (`unzip -l app.apk | grep mediapipe`).
