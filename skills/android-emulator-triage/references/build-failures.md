---
title: Build failures
summary: nothing reaches the device; how to read a failed Gradle build, the failures walked (no SDK location, a compile error, a JavaScript bundle that will not build), the JDK and missing android directory cases from the documentation, a failed EAS build, and an APK that builds and will not install
status: complete
sources:
  - "./gradlew assembleDebug and assembleRelease output (Gradle 9.4.1, Kotlin 2.3.0, launched under JDK 17) on one sample project (Expo SDK 58.1.4, React Native 0.88.2), with three failures induced one at a time: ANDROID_HOME unset with no local.properties, a type error appended to MainActivity.kt, and a syntax error appended to App.js (built release, then debug and launched against Metro). The compile error was built twice, and the two logs order its lines differently"
  - "./gradlew --version (the Launcher JVM and Daemon JVM lines)"
  - https://docs.gradle.org/current/userguide/command_line_interface.html (--stacktrace, --info, --debug, --scan, --console=plain)
  - https://docs.gradle.org/current/userguide/build_scans.html (a Build Scan sends build metadata to the Build Scan Service; the terms prompt)
  - https://developer.android.com/build/building-cmdline (running Gradle tasks through the wrapper; where the APK lands)
  - https://developer.android.com/build/jdks (JAVA_HOME decides which JDK runs Gradle from the command line; Android Gradle Plugin 8.x requires JDK 17)
  - https://docs.expo.dev/workflow/continuous-native-generation/ (prebuild creates the android and ios directories; they are added to .gitignore in a new project; --clean)
  - https://docs.expo.dev/more/expo-cli/ (run:android runs prebuild once when the native directory is absent)
  - https://docs.expo.dev/build-reference/troubleshooting/ (failed build phases on the build page, and 'Often, the earliest phase with errors will contain the most useful information'; verifying locally; the JavaScript bundle phase and npx expo export)
---

# Build failures

Reference for **android-emulator-triage**. The symptom is that no new build reaches the
emulator: Gradle stopped, an EAS build failed, or the APK was refused at install. The
log is the build tool's own output, nothing on the device, so logcat has no part in
this layer.

Two things look like a build failure and are not. An app that installs and then shows
yesterday's behavior is a stale binary: **android-emulator-harness**
`references/apk.md`, "Know which build you have". An app that installs and dies at
launch is a runtime failure: `references/runtime-failures.md`.

## Read a failed Gradle build

Keep the output in a file and read it from the bottom:

```bash
./gradlew assembleDebug > build.log 2>&1; echo "exit $?"      # in the android/ directory
grep -nE "^e: | FAILED$|^\* What went wrong|^BUILD (FAILED|SUCCESSFUL)" build.log
```

Every failed build on the walk ended the same way: exit code 1, a `BUILD FAILED in <time>`
line, and above it a block that starts `FAILURE: Build failed with an exception.` with
two parts worth reading:

- **`* What went wrong:`** names the task that failed
  (`Execution failed for task ':app:compileDebugKotlin'.`) or, for a failure before any
  task ran, the build file and line under `* Where:`.
- **The cause is above that block,** in the output of the task itself, next to the
  `> Task :<name> FAILED` line: on either side of it, so read a few lines both ways. The
  block's own detail was often a wrapper
  (`Compilation error. See log for more details`,
  `Process 'command 'node'' finished with non-zero exit value 1`).

The `* Try:` list is Gradle's own advice. `--stacktrace` prints the stack trace "also
for user exceptions (e.g. compile error)", `--info` raises the log level, and
`--console=plain` turns off color and rich output, which keeps a log file readable.
`--scan` is different in kind: per Gradle's documentation it "captures your build
metadata and sends it to the Build Scan Service", and may prompt for agreement to its
terms. That publishes data off the machine, so leave it off unless the owner of the
project asks for it.

## The failures walked

### No SDK location

```text
* Where:
Build file '<project>/android/build.gradle' line: 25

* What went wrong:
A problem occurred evaluating root project '<name>'.
> Failed to apply plugin 'com.facebook.react.rootproject'.
   > A problem occurred configuring project ':app'.
      > SDK location not found. Define a valid SDK location with an ANDROID_HOME environment variable or by setting the sdk.dir path in your project's local properties file at '<project>/android/local.properties'.
```

It failed in 8 seconds, while Gradle was still configuring the project, so there is no
failed task to look for; the innermost `>` line is the cause. **Next check:**
`echo "$ANDROID_HOME"` in the shell that runs Gradle. The variable block in the harness
`references/prerequisites.md` exports it; a new shell, or a wrapper that resets the
environment, does not have it.

### A compile error in native code

```text
> Task :app:compileDebugKotlin
e: file:///<project>/android/app/src/main/java/.../MainActivity.kt:62:25 Initializer type mismatch: expected 'Int', actual 'String'.
> Task :app:compileDebugKotlin FAILED
```

The `e:` line is the cause: file, line, column, and message. `* What went wrong:` named
only the task. The order above is one build's. A second build of the same error, also
logged with `> build.log 2>&1`, put the `e:` line directly below
`> Task :app:compileDebugKotlin FAILED`, so look for it near the failed task and not on
a fixed side. **Next check:**
`grep -n "^e: " build.log` lists every compile error in the run, wherever it landed.

### The JavaScript bundle will not build

A release build of a React Native app bundles the JavaScript as a Gradle task, so a
JavaScript error can fail an Android build:

```text
> Task :app:createBundleReleaseJsAndAssets FAILED
Android Bundling failed 319ms index.js (592 modules)
 ERROR  SyntaxError: <project>/App.js: Unexpected token (53:15)
```

`* What went wrong:` said only that `node` exited 1; the Metro lines above it name the
file and position. The same source built a debug APK with `BUILD SUCCESSFUL`, since
`assembleDebug` ran no bundle task, and failed on the device instead: a red screen at
launch carrying the same `SyntaxError` (`references/runtime-failures.md`, "The bundle
did not load"). So a clean debug build says nothing about whether the JavaScript
bundles. The task was `:app:createBundleReleaseJsAndAssets` on
React Native 0.88.2; Expo's troubleshooting page writes it as
`:app:bundleReleaseJsAndAssets`, so match `BundleReleaseJsAndAssets`. **Next check:**
Expo documents `npx expo export` as the way to build the production bundle alone,
without the rest of the build.

## From the documentation, not walked

### The wrong JDK

Run from the command line, Gradle uses the JDK that `JAVA_HOME` names when it is set,
and the Android Gradle Plugin has a minimum (8.x requires JDK 17). **Next check:**

```bash
./gradlew --version | grep -E "JVM"
# Launcher JVM:  17.0.21.1 (...)
# Daemon JVM:    /usr/lib/jvm/java-17-openjdk-amd64 (no Daemon JVM specified, using current Java home)
```

Compare that with what the harness `references/prerequisites.md` sets. No build was run
under a wrong JDK for this file, so the exact error text is not recorded here.

### There is no android/ directory

An Expo project that uses Continuous Native Generation keeps `android/` out of the
repository (Expo adds it to `.gitignore` in a new project), so a clean checkout has no
`gradlew` to run. `npx expo prebuild` creates the directory, and `npx expo run:android`
runs prebuild once by itself when the directory is absent. `--clean` deletes the
existing native directories before generating; without it, prebuild layers changes on
top of the files that are there. The three routes to a build from there are listed in
**expo-android-emulator** `references/development-builds.md`, "Getting one".

## A failed EAS build

The log is on the build's page, split into phases. Expo's guidance is to expand the
failed phases, and it names where to start: "Often, the earliest phase with errors will
contain the most useful information and any subsequent failed phase will have cascaded
from the first." That is a starting point, in Expo's own word "often", and not a
verdict; when the earliest failed phase does not explain the failure, read the later
ones. The Gradle phase holds the same output described above, so read it the same way.
To take EAS out of the question, Expo documents building the same variant on your own
machine (`npx expo run:android --variant release`); a build that fails there too is a
project failure, not a service one. Finding a build and its artifact is the harness
`references/apk.md`, "An EAS artifact".

## It builds and will not install

`adb install` prints `Failure [<CODE>]` and exits 1, and the device keeps what it had.
The codes met so far (no matching ABI, a version downgrade, and an unsigned APK) and
what each one means are in the harness `references/apk.md`, "Install". An install is
confirmed by `Success` and exit 0, never by the package being present afterward.

## See also

- **android-emulator-harness** `references/apk.md`: getting an APK, pinning down which
  build it is, and installing it.
- **android-emulator-harness** `references/prerequisites.md`: the SDK, the JDK, and the
  variable block a build shell needs.
- `references/logging.md`: where each layer's log lives.
- `references/runtime-failures.md`: when the build succeeds and the app then breaks.
