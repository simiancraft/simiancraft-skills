---
title: Running under Expo Go
summary: the Expo Go exception on the emulator; the project runs inside Expo Go's own package, so it is installed, opened, and driven differently from a build of the app, and only when the SDK versions match
status: complete
sources:
  - https://docs.expo.dev/develop/development-builds/faq/ (Expo Go is a pre-built app with a fixed set of native libraries; what it cannot do)
  - https://docs.expo.dev/get-started/set-up-your-environment/ (the Play Store id host.exp.exponent; Expo CLI installs Expo Go on the emulator when you press A)
  - https://docs.expo.dev/workflow/android-studio-emulator/ (installing a specific Expo Go version; the expo-go CLI download command)
  - https://docs.expo.dev/more/expo-cli/ (the launch target, --go, the /_expo/open endpoint and its expo runtime)
  - https://docs.expo.dev/linking/into-your-app/ (Expo Go uses the exp:// scheme; the development URL)
  - https://docs.expo.dev/linking/overview/ (support for incoming links in Expo Go is limited)
  - https://docs.maestro.dev/get-started/supported-platform/react-native (with Expo Go, use openLink, not launchApp with a custom appId)
  - "Output of bunx expo-go download android, aapt2 dump badging on the downloaded APKs, GET /_expo/open on Expo CLI 58.1.26, and adb, am, uiautomator, and Maestro 2.14.0 against Expo Go 58.0.7 and 59.0.2 with an Expo SDK 58 project, on emulator 37.3.10, API 34 google_apis x86_64, booted headless"
---

# Running under Expo Go

Reference for **expo-android-emulator**. Expo Go is Expo's own pre-built app. A project
without custom native code can run inside it with no build at all, which makes it the
one launch kind where **your app's package is not on the device**. Everything the
harness does by package name (`pm path`, the launcher intent, Maestro's `launchApp`)
has to address Expo Go instead, and the project is chosen by a link.

## Recognize it

The package in front is `host.exp.exponent`:

| The read names | Meaning |
|---|---|
| `host.exp.exponent/.experience.HomeActivity` | Expo Go's own home screen; no project is open |
| `host.exp.exponent/.experience.ExperienceActivity` | a project is open (or loading) |
| `host.exp.exponent/.experience.ErrorActivity` | Expo Go refused or failed to load the project |

With a project open, the hierarchy holds your app's nodes under the package
`host.exp.exponent`, not under your app's package.

## Get the matching Expo Go

Expo CLI installs Expo Go on the emulator by itself when you press A in its terminal
(or start it with `--android`); neither was walked here. To install it yourself on one
named device:

```bash
bunx expo-go download android <sdk-version>     # writes Expo-Go-<version>.apk to the current directory
"$ADB" install -r -g Expo-Go-<version>.apk      # must print Success
```

Pass the project's SDK version, not `latest`. On the walk `latest` fetched Expo Go
59.0.2 for an SDK 58 project, and opening the project in it landed on `ErrorActivity`
with "Project is incompatible with this version of Expo Go" above "The installed version
of Expo Go is for SDK 59." and "The project you opened uses SDK 58." `download android 58`
fetched 58.0.7, which opened the project. The project's SDK version is the major version
of its `expo` dependency in `package.json`.

## Serve and open the project

Start Metro as in `development-builds.md` ("Start Metro and check it is yours"), with the
Expo Go target:

```bash
CI=1 bunx expo start --go --port <port> > /tmp/metro.log 2>&1 &
```

`--go` always targets Expo Go; a project without `expo-dev-client` targets it by
default, which is what was walked. The link is on Expo Go's `exp://` scheme and carries
Metro's address unencoded:

```bash
curl -s "http://localhost:<port>/_expo/open?platform=android&runtime=expo"
# "url":"exp://192.168.1.20:8081?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1"   (values are examples)

"$ADB" shell "am start -W -a android.intent.action.VIEW -d 'exp://10.0.2.2:<port>?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'"
# Status: ok
# Activity: host.exp.exponent/.experience.ExperienceActivity
```

- **The host follows the same rules as a development build**
  (`development-builds.md`, "Reach Metro from the emulator"): `10.0.2.2` needs nothing,
  and `localhost` or `127.0.0.1` needs `adb reverse` first. `exp://10.0.2.2:<port>` is
  the form walked.
- **Quote the link for the device shell** as shown; it contains `&`. Only Expo Go
  answered the `exp://` scheme on the device walked
  (`"$ADB" shell cmd package query-activities --brief -a android.intent.action.VIEW -d "exp://x"`
  listed `host.exp.exponent/.LauncherActivity` alone), so no package is named.
- **The automation parameters work here too.** Without them, on a first launch, Expo Go
  opened the project with the developer-menu onboarding over it (`known-prompts.md`).
- **Readiness** is the same three signals as a development build: `/status`, an
  `Android Bundled` line in the Metro log, then a selector from your first screen.

## Driving it with Maestro

Maestro's documentation states the exception: with Expo Go "you cannot use `launchApp`
with a custom `appId` because your app runs inside the Expo container", and the flow
should use `openLink` with the development URL. Use your dev server's port in that URL;
the port in Maestro's own example is not Expo CLI's default.

```yaml
appId: host.exp.exponent
---
- openLink: "exp://10.0.2.2:8081?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1"
- assertVisible: "<text on your first screen>"
```

The bare string matches visible text. To assert by `testID`, use the `id` field
(`development-builds.md`, "Open it").

That flow passed from a cleared Expo Go. A flow whose `appId` is your app's own package
fails at `launchApp` with `Package <appId> is not installed`, because it is not.

## Limits

- **Native code.** Expo Go "comes with a fixed set of native libraries built in" and
  cannot be changed after it is installed. A project that needs a native library
  outside that set, or its own app name and icon, needs a development build.
- **Links into the app.** Expo's linking guide says support for incoming links in Expo
  Go is limited and recommends a development build for testing them.
- **Identity.** Your app's package is not installed, so a check by that package name
  (`pm path`, `dumpsys package`, a permission grant) finds nothing, and the same check
  on `host.exp.exponent` describes Expo Go, not your app.

When any of these matters, build a development build and follow
`development-builds.md`.

## See also

- `launch-kinds.md`: Expo Go beside the other three kinds.
- `development-builds.md`: Metro, the route from the emulator, and readiness.
- `known-prompts.md`: the developer menu and onboarding, which Expo Go shares.
- **expo-ios-simulator** `references/expo-go.md`: the same exception on iOS.
