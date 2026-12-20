---
title: APK acquisition and first launch
summary: get an APK from a local Gradle build or an EAS artifact, pin down which build it is, find its package, install it with its permissions, dispatch the launcher, and read the landing activity
status: complete
sources:
  - "adb help (install and its -r and -g flags, -s SERIAL) and adb install output on a booted emulator"
  - "aapt2 dump (the badging, packagename, and permissions subcommands) and their output on a built APK"
  - "adb shell pm help (path, list packages, grant, revoke, resolve-activity) and adb shell am help (start -W, -n, force-stop), read on a booted emulator"
  - "adb install, pm grant, pm revoke, monkey, dumpsys package, and dumpsys activity activities output on booted google_apis emulators (API 30 x86, API 34 x86_64, and API 36 x86_64), with one sample app"
  - "eas build:list, build:download, and build:run --help (eas-cli 28.5.0); no eas command was run against an account"
  - "./gradlew assembleRelease and installDebug output on one sample project (the unsigned release APK and its refusal; what installDebug grants)"
  - https://developer.android.com/build/building-cmdline (assembleDebug, installDebug, the output directory, debug and release signing)
  - https://developer.android.com/tools/adb (install, the package manager and activity manager commands)
  - https://developer.android.com/tools/aapt2 (the dump subcommands)
  - https://developer.android.com/studio/test/other-testing-tools/monkey (the -p and -c constraints)
  - https://docs.expo.dev/build-reference/apk/ (EAS builds an AAB by default; the profile settings that produce an APK; eas build:run downloads a build and installs it on the emulator)
  - https://docs.expo.dev/build-reference/project-upload/ (by default the project archive includes uncommitted and untracked files, except those the ignore files exclude)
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
- **Download only.** `eas build:download --build-id <id>` downloads the build's
  application archive. `--non-interactive` runs it in non-interactive mode, and `--json`
  switches it to JSON output (other messages go to stderr) and implies
  `--non-interactive`. The help does not say where the file is written; take the
  location from what the command prints on your run. Install that file yourself, as
  below.
- **Download and install.** `eas build:run -p android --latest` (or `--id <id>`)
  downloads the build and installs it on the Android Emulator. With no build named, it
  shows a list of the project's builds to select from, which is a prompt. Its help sets
  three limits for an unattended run:
  - No option names the Android device. `--simulator` takes an iOS simulator name or
    UDID, and nothing else in the list selects a target, so with more than one emulator
    up you cannot say which one receives the build. Afterward, ask each serial
    (`"$ADB" -s <serial> shell pm path <package>`).
  - No option grants permissions. Read what is granted afterward ("Permission grants").
  - There is no `--non-interactive` flag, unlike `build:list` and `build:download`.

  The help calls this running the build, and Expo's page says only that the installed
  build appears on the home screen; neither settles what is in the foreground when the
  command returns, so read it yourself ("Hand off at the landing activity"). When any of
  this matters, download and install yourself.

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

- **The source commit.** For an EAS build, filter by the commit recorded with the build:
  `eas build:list -p android --git-commit-hash <sha> --json --non-interactive` returns
  only builds created with that git commit hash. A match says which commit hash the
  build was created with; it does not show that the build's source was that commit's
  tree. Under Expo's default upload you need not commit before a build, and the project
  archive "includes uncommitted and untracked files, except the files that your ignore
  files exclude" (https://docs.expo.dev/build-reference/project-upload/), so a build
  made from a working directory with uncommitted changes can match the hash and still
  hold source the commit does not. The list is paged (`--limit` defaults to 10 and is
  capped at 50; `--offset` moves the start), so page through before concluding a build
  is not there. Pass the full hash; the help does not say whether a short one matches.
  For a local build, the commit is the tree you built from; note it, and note whether
  the tree was dirty.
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
"$ADB" install -r -g app.apk        # must print Success and exit 0; stop on anything else
"$ADB" shell pm path "$PKG"         # package:/data/app/.../base.apk
```

- `-r` replaces an installed copy of the app.
- `-g` grants all runtime permissions at install time (next section).
- **The install's own result is the confirmation:** `Success` and exit 0. A refused
  install prints `adb: failed to install app.apk: Failure [<CODE>]` (often with
  `: <detail>` after the code, inside the brackets) and exits 1, and the device keeps
  whatever it had.
- **`pm path` counts only after a `Success`.** It prints the installed APK's path and
  exits 0, or prints nothing and exits 1 when the package is not installed. It reports
  any installed copy, so it cannot tell a new install from an old one: a file with
  version code 1, refused over an installed version code 2, left the device on 2 with
  its `lastUpdateTime` unmoved.
- **The codes come in more than one family,** so match `Failure [`, not a prefix. The
  three seen while walking this reference:
  - `INSTALL_FAILED_NO_MATCHING_ABIS`: none of the ABIs on the APK's `native-code:` line
    (`"$AAPT2" dump badging app.apk`) is in the device's
    `"$ADB" shell getprop ro.product.cpu.abilist`. Worth knowing before you pick an
    emulator image.
  - `INSTALL_FAILED_VERSION_DOWNGRADE`: the file's version code is lower than the
    installed one. `"$ADB" help` lists `-d` for this ("allow version code downgrade
    (debuggable packages only)").
  - `INSTALL_PARSE_FAILED_NO_CERTIFICATES`: the APK is unsigned, as an `assembleRelease`
    output is when the project configures no release signing.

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
  These change a runtime permission that the app's manifest declares. A clean exit does
  not show that anything changed, so read the permission back (below) after each one.
  For any other permission, the three images walked did not agree:
  - An install-time permission such as `INTERNET` was refused on all three with a
    `SecurityException` (`is not a changeable permission type`), exit 255.
  - A permission the manifest lacks was refused on API 30 and API 34 with a
    `SecurityException` (`has not requested permission`), exit 255. On API 36 the same
    `pm grant` and `pm revoke` printed nothing and exited 0, and nothing was granted.

  This is the route when the install was not yours to flag: `./gradlew installDebug`
  granted no runtime permission to the sample walked, and `eas build:run --help` lists
  no option that grants any.
- **What the manifest declares:** `"$AAPT2" dump permissions app.apk`.
- **What is granted now.** Ask for the one permission you need, by name:
  ```bash
  "$ADB" shell dumpsys package "$PKG" | grep "android.permission.CAMERA: granted="
  # android.permission.CAMERA: granted=true, flags=[ ... ]
  ```
  Only `granted=true` on that permission's own line is a grant; no line (the grep exits
  1) is not one. A declared runtime permission that is not granted reads
  `granted=false`: `pm grant` turned that line to `granted=true` and `pm revoke` turned
  it back, on all three images. A declared permission had no line at all in two cases:
  - **A read made straight after the install.** After an install without `-g`, the read
    above, run as the next command, found no line on API 30 and API 36 (exit 1). Within
    about a quarter of a second of the install returning, with nothing else done to the
    device, both listed `CAMERA` and `RECORD_AUDIO` with `granted=false`, and kept
    listing them. API 34 listed them on the first read. A miss straight after an
    install is a reason to read again, not a finding.
  - **`POST_NOTIFICATIONS` on API 30.** The sample declares it, and it had no line at
    any point there, even after `-g`; API 34 and API 36 listed it with the others.

  So gate on finding `granted=true` for the permission you need. A check that passes
  when it finds no `granted=false` also passes on a missing line, and the number of
  lines differs by image, so do not count them. `grep "granted="` alone shows the whole
  list when you want to see it.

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
the trailing `1` is the event count. A dispatched launch ends with `Events injected: 1`
and exit 0; that is the Monkey's result, not the app's (see the hand-off below). A
package that is not installed, or has no launcher activity, ends with
`** No activities found to run, monkey aborted.` and a nonzero exit.

To start the activity by name instead (for example, a cold start you can time):

```bash
"$ADB" shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER "$PKG"
# last line: com.example.app/.MainActivity    ("No activity found" when there is none)
"$ADB" shell am force-stop "$PKG"                         # only if you want a cold start
"$ADB" shell am start -W -n com.example.app/.MainActivity # -W waits; prints Status: ok, LaunchState, and TotalTime
```

## Hand off at the landing activity

`Events injected: 1` says the launch intent was dispatched. It does not say the app
started, stayed up, or is in front: on every image walked, a launch that ended on a
permission dialog printed the same line. Read what is in the foreground, and gate on
that, not on the Monkey's exit and not on a sleep:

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
all three images this was read on (API 30, API 34, and API 36), while the other matching
line reads `topResumedActivity=` on API 34 and API 36 and `mResumedActivity:` on API 30,
so a grep for `topResumedActivity` prints nothing on the oldest image.

The read reports what is in front at that moment and nothing more; it does not say how
the device got there. Take the cases in this order:

- **The line names your package.** An activity of the app is in front. The activity it
  names decides the next step; that decision is the launch-type fork in the harness
  `SKILL.md`, which takes over from here.
- **The line names `GrantPermissionsActivity`** (on the images walked,
  `com.google.android.permissioncontroller/com.android.permissioncontroller.permission.ui.GrantPermissionsActivity`).
  A runtime-permission dialog is in front, and the loop above runs out its 30 tries. On
  every image walked this was the sample app asking, at start, for a permission it did
  not hold; that is a prompt waiting for an answer, not a crash. Read what is granted
  ("Permission grants"), then `am force-stop` the app, `pm grant` the permission, and
  launch again; or, when the prompt is itself under test, drive the dialog. The
  force-stop alone left the dialog in front on every image walked; the read named the
  app only after the launch that followed the grant. Rule this out before looking for a
  crash.
- **The line names something else** (the home screen's launcher activity, or another
  package). That is what is visible now; by itself it does not say whether the app never
  started, started and exited, or sits behind another window. Re-read the launch
  command's output, then run the harness's logcat gate for a crash at startup before
  going further.

## See also

- The harness `SKILL.md`: the launch-type fork and the developer menu, which follow the
  landing activity.
- `driving.md`: login ("Log in"), once the app is in front.
- **android-emulator-mask-testing**: checks the APK's native libraries against the
  emulator image before installing (`unzip -l app.apk | grep mediapipe`).
