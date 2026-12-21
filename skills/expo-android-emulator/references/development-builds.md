---
title: Development builds
summary: connect an installed Expo development build to Metro on the emulator; start and check Metro, reach it through 10.0.2.2 or adb reverse, build and open the launch link on the app's own scheme, wait for the bundle, know what a relaunch does, and remove the reverse mapping afterward
status: complete
sources:
  - https://docs.expo.dev/develop/development-builds/introduction/ (expo-dev-client; npx expo run:android; npx expo start targets the development build)
  - https://docs.expo.dev/develop/development-builds/use-development-builds/ (the launcher screen)
  - https://docs.expo.dev/develop/development-builds/development-workflows/ (the launch URL forms by SDK, the exp+slug default scheme, the reserved __expo_ parameters, automation, the reserved expo-development-client path)
  - https://docs.expo.dev/versions/latest/sdk/dev-client/ (launchMode, addGeneratedScheme, toolsButton, skipOnboarding, showMenuAtLaunch)
  - https://docs.expo.dev/more/expo-cli/ (npx expo start, --dev-client, --port, --localhost, the /_expo/open endpoint, CI, EXPO_NO_DEV_MENU, npx expo run:android and its options)
  - https://docs.expo.dev/guides/local-app-development/ (what npx expo run:android does)
  - https://developer.android.com/studio/run/emulator-networking-address (10.0.2.2 is the alias to the host loopback interface)
  - https://reactnative.dev/docs/running-on-device (adb reverse tcp:8081 tcp:8081)
  - https://docs.maestro.dev/reference/commands-available/launchapp (stopApp defaults to true)
  - https://docs.maestro.dev/reference/commands-available/openlink (opens a deep link on the device)
  - https://docs.maestro.dev/reference/commands-available/assertvisible (a bare string is shorthand for the text selector; id is its own field)
  - "adb help (reverse, reverse --list, reverse --remove, reverse --remove-all), adb shell am help (start -W, the intent arguments, the trailing package), and adb shell pm help (query-activities), read on a booted emulator"
  - "Output of Expo CLI 58.1.26 for one sample project (expo start --dev-client --port, GET /status, GET /_expo/open, the Metro log) and of adb, am, and Maestro 2.14.0 against its development build (expo-dev-client 58.0.23) on emulator 37.3.10, API 34 google_apis x86_64, booted headless"
---

# Development builds

Reference for **expo-android-emulator**. A development build is a debug build of your
app that includes `expo-dev-client`. Launched from the home screen it shows a launcher
screen and waits; it runs your project only once it has been pointed at a dev server.
This file takes an installed development build to its first screen. Every command uses
`$ADB` and `$MAESTRO` from the harness variable block.

## Getting one

The build itself is the harness's business (**android-emulator-harness**
`references/apk.md`). Three routes produce a development build, once the project has
`expo-dev-client` installed:

- **Local Gradle:** `./gradlew assembleDebug` in the project's `android/` directory.
  This is the route walked for this file.
- **Expo CLI:** `npx expo run:android`, which per Expo's guide "compiles and installs the
  native binary on your device or emulator, then starts the Metro bundler". Its options
  include `--device`, `--port`, and `--no-bundler`. It was not walked here.
- **EAS:** a build profile with `developmentClient: true`, fetched as in the harness
  reference.

## Start Metro and check it is yours

Run this in the project root, as its own long-lived process:

```bash
CI=1 bunx expo start --dev-client --port <port> > /tmp/metro.log 2>&1 &
for i in $(seq 1 60); do
  curl -s "http://localhost:<port>/status" | grep -q packager-status:running && break; sleep 1
done
curl -si "http://localhost:<port>/status" | grep -i x-react-native-project-root
# X-React-Native-Project-Root: /path/to/your/project
```

- **`--dev-client`** always targets a development build. Without the flag, Expo CLI
  picks a development build when `expo-dev-client` is installed in the project and Expo
  Go otherwise.
- **`--port`** defaults to 8081. Every link below must carry the same port.
- **`CI=1`** turns off Expo CLI's interactive functionality, so nothing waits on a
  terminal. Expo CLI then printed `Metro is running in CI mode, reloads are disabled.`;
  what that does to a running app when a source file changes was not walked.
- **`/status`** answers `packager-status:running` once Metro is serving. Its
  `X-React-Native-Project-Root` header names the project directory; read it, since a
  `running` answer from another project's Metro on the same port looks identical.
- The loop gives up silently after 60 tries; confirm the last `curl` printed the header
  before going on, and read `/tmp/metro.log` if it did not.

## Reach Metro from the emulator

The emulator is a separate network host. `localhost` inside it is the emulator, not your
machine. Pick one row:

| Host in the link | What it needs first | What happened on the walk |
|---|---|---|
| `10.0.2.2` | nothing; Android documents it as the "Special alias to your host loopback interface" | loaded |
| `localhost` or `127.0.0.1` | `"$ADB" reverse tcp:<port> tcp:<port>` | loaded with the reverse in place; without it, the error activity below |
| the machine's LAN address | the emulator's network must be able to reach it | loaded on the host walked |

`10.0.2.2` is the fallback that needs no setup; use it unless something requires
`localhost`.

```bash
"$ADB" reverse tcp:<port> tcp:<port>     # prints the port
"$ADB" reverse --list                    # host-19 tcp:<port> tcp:<port>   (the first field varies)
```

The mapping has to be in place when the link is opened and for as long as the app talks
to Metro through `localhost`. Taking it away is the last step of the session ("When the
session is over"), not part of the setup.

A link whose host the emulator cannot reach does not hang. The read names
`<package>/expo.modules.devlauncher.launcher.errors.DevLauncherErrorActivity`, and the
screen reads "There was a problem loading the project." above the exception, for example
`java.net.ConnectException: Failed to connect to localhost/127.0.0.1:<port>`. Fix the
route and open the link again.

## The launch link

### Ask the dev server for it

Expo CLI serves the link it would open itself:

```bash
curl -s "http://localhost:<port>/_expo/open?platform=android"
# the shape of the reply; the values are examples
# {"scheme":"exp+my-app","availableRuntimes":["custom"],"runtime":"custom",
#  "url":"exp+my-app://?__expo_url=http%3A%2F%2F192.168.1.20%3A8081&__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1",
#  "appId":"com.example.app"}
```

`GET` is a dry run: it returns the link and opens nothing. `url` is the link, `scheme`
the scheme it is built on, and `appId` the Android package from the project config. On
the walk the reported host was the machine's LAN address, and, because Expo CLI was not
interactive, the link already carried the three automation parameters described below.
Swap the encoded host for `10.0.2.2` when the LAN address is not reachable from the
emulator.

The same endpoint accepts `POST` to open the project the way pressing A in the terminal
does. That was not walked; it takes no device serial, so with more than one device
attached, dispatch the link yourself as below.

### Or build it

The link is on **the app's own scheme**, and its payload is the URL-encoded address of
Metro. There are two forms, by SDK:

| Expo SDK | Form |
|---|---|
| 58 and later | `<scheme>://?__expo_url=<encoded Metro URL>` |
| 57 and earlier | `<scheme>://expo-development-client/?url=<encoded Metro URL>` |

Expo documents the older form as still working on SDK 58 and later; both loaded the
SDK 58 sample. `expo-development-client` in the older form is a reserved path on the
app's scheme, not a scheme of its own: the sample build registered no
`expo-development-client` scheme, and a link on a scheme nothing registers is refused
(below).

- **The scheme.** `expo-dev-client` registers `exp+<slug>` by default (`slug` from the
  app config), and the app config's own `scheme` is registered beside it when one is
  set. Launch links were opened on those two app-specific schemes and on no other: the
  sample that set a scheme loaded from a link on either one. The sample that set none
  declared `exp+<slug>` and no scheme of its own. Those are not the only schemes in a
  development build's manifest: the read below also printed `expo-dev-launcher` for both
  samples, and `https` for every sample, release builds included. No launch link was sent
  on either of those. Read what a build declares, or which installed packages answer a
  scheme:
  ```bash
  "$AAPT2" dump xmltree --file AndroidManifest.xml app.apk | grep 'android:scheme'
  "$ADB" shell cmd package query-activities --brief -a android.intent.action.VIEW -d "<scheme>://x"
  ```
- **The encoding.** `http://10.0.2.2:8081` becomes `http%3A%2F%2F10.0.2.2%3A8081`.
  Decode a link to check what it points at before blaming the app:
  ```bash
  node -e 'console.log(encodeURIComponent(process.argv[1]))' "http://10.0.2.2:<port>"
  node -e 'console.log(decodeURIComponent(process.argv[1]))' "<link>"
  ```
- **The automation parameters** (SDK 58 and later), appended with `&`:
  `__expo_disable_onboarding=1` skips the first-launch onboarding,
  `__expo_disable_auto_launch=1` keeps the developer menu closed at start, and
  `__expo_disable_fab=1` hides the tools button. Per Expo, the last two apply to the
  launched process only, and onboarding stays dismissed once skipped. The older form
  takes `disableOnboarding=1`, `disableAutoLaunch=1`, and `disableFab=1` beside `url`.
  What each one prevents is in `known-prompts.md`.

### Open it

```bash
"$ADB" shell "am start -W -a android.intent.action.VIEW -d '<link>' <package>"
# Status: ok
# Activity: <package>/.MainActivity
```

- **Quote twice.** The outer double quotes are for your shell and the inner single
  quotes for the device's. With only host quoting, the device shell cut the link at the
  first `&`: `am start` still printed `Status: ok` and the project still loaded, but the
  automation parameters were gone and the onboarding appeared.
- **Name the package** as the last argument. When two installed apps register the same
  scheme (a development build beside a release build of the same app, say), the link
  without it lands on the system chooser (`known-prompts.md`).
- **`Status: ok` is the dispatch, not the app.** It printed in every case above,
  including the cut link. A scheme nothing registers gives
  `Error: Activity not started, unable to resolve Intent`.

From a Maestro flow, the same link works as the first step:

```yaml
appId: com.example.app
---
- openLink: "exp+my-app://?__expo_url=http%3A%2F%2F10.0.2.2%3A8081&__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1"
- assertVisible: "<text on your first screen>"
```

A bare string is Maestro's shorthand for the `text` selector, so it matches visible copy
and misses a `testID` that differs from the label. To assert by `testID`, name the field:

```yaml
- assertVisible:
    id: "<testID on your first screen>"
```

On the sample, a button with `testID="err"` and the title `Log error` passed
`id: "err"` and failed the bare string `"err"`.

## Readiness

`am start -W` returns with the app's activity resumed and no JavaScript in it yet. Three
signals, in order:

1. **Metro is serving:** `/status`, above, before the link is opened.
2. **The bundle was built.** The Metro log gains a line for this launch:
   ```bash
   grep -c 'Android Bundled' /tmp/metro.log     # count before the link, then wait for it to rise
   # Android Bundled 3132ms index.js (716 modules)
   ```
   The time in that line ran from about 0.3 to about 3 seconds on the sample; do not
   replace the wait with a fixed sleep.
3. **The app's own first screen is in the hierarchy.** Gate on a selector from your app
   (`assertVisible` in the flow, or `"$MAESTRO" hierarchy`), never on the activity name:
   `.MainActivity` was already resumed while the log still had no `Bundled` line.

If the second signal never comes, read the foreground activity again; the error
activity above and the prompts in `known-prompts.md` are the usual reasons.

If the second signal has come and the third has not, do not wait longer on the app's
selector. The onboarding and the developer menu take the app's nodes out of the
hierarchy while they are up, so look for those two first, clear whichever is there, and
only then assert the first screen (`known-prompts.md`, "Check before dismissing"). A
link that carries the three automation parameters showed neither.

## What a relaunch does

A development build remembers the last project it opened (`launchMode` defaults to
`most-recent`), and a start from the launcher carries no link, so no automation
parameters:

- **Stopped and started again with Metro up** (`am force-stop`, then the launcher
  intent): it loaded the last project again. What was over the project depended on what
  the build had already shown since its data was last cleared. Each row started from
  `pm clear`:

  | Before the relaunch | Over the project at the relaunch |
  |---|---|
  | opened by a link with all three parameters, so neither the onboarding nor the menu had been shown | the developer menu; the app's nodes absent |
  | the same build, relaunched once more | nothing; the first screen, with the tools button |
  | opened by a link with no parameters, onboarding left up | the onboarding and the menu again |
  | the onboarding cleared with `Continue`, the menu closed with Back | nothing; the first screen, with the tools button |
  | opened by a link with only `__expo_disable_onboarding=1`, which showed the menu; closed with Back | nothing; the first screen, with the tools button |

- **Started with Metro down:** it fell back to the launcher screen
  (`DevLauncherActivity`).
- **Maestro `launchApp`** stops the app first (`stopApp` defaults to `true`), so a plain
  `launchApp` in a flow is the first case, with the same dependence on what the build
  has shown: from the first row it reloaded the project with the developer menu open,
  and run again it reloaded the project with nothing over it.

So after a start that carries no link, the menu or the onboarding may be in front or
may not, and a flow cannot assume either. Avoid the question where you can: open the
link first and use `launchApp` with `stopApp: false`, or start the flow with `openLink`
as above. Where a run does restart the app, wait for the bundle, check for the
onboarding and the menu before dismissing either, then assert the app's screen
(`known-prompts.md`, "Check before dismissing").

To change the defaults for every launch instead of per link, `expo-dev-client`'s config
plugin takes `showMenuAtLaunch`, `skipOnboarding`, and `toolsButton`; those are
build-time settings and were not walked here.

## When the session is over

Remove the reverse mapping this session made, and only that one:

```bash
"$ADB" reverse --remove tcp:<port>       # prints nothing
"$ADB" reverse --list                    # the mapping is gone; any other is still listed
```

`reverse --remove` takes the device-side port and removes that single mapping; a second
mapping made beside it was still listed afterward. `reverse --remove-all` removes every
reverse mapping on the device, including ones another tool or session made, so it is not
the cleanup for one port. Removing a mapping that is not there exits non-zero with
`adb: error: listener 'tcp:<port>' not found`.

## See also

- `launch-kinds.md`: confirming the build is a development build before any of this.
- `known-prompts.md`: onboarding, the developer menu, the tools button, and LogBox.
- `expo-go.md`: the same project in Expo Go, when it has no custom native code.
- **android-emulator-harness** `references/apk.md`: building or fetching the APK and
  installing it.
