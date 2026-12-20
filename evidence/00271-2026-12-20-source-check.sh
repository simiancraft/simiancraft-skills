#!/usr/bin/env bash
# Check what skills/android-emulator-harness/references/apk.md says about Gradle, EAS, adb, aapt2,
# the Monkey, and permissions against the primary sources the file names in its `sources:` list:
# the cited documentation pages (fetched when this runs), the eas-cli command help, and the
# published eas-cli package's own source.
#
# Usage (inside a clone of the repository; needs network access, curl, python3, npm, and bunx):
#   bash 00271-2026-12-20-source-check.sh <commit>
# Reads only. It downloads the eas-cli package tarball and the pages into a temporary directory,
# which it removes. It runs no EAS command that talks to an account, and it starts no emulator.
set -u
SHA="$1"
DOC=skills/android-emulator-harness/references/apk.md
EAS_VERSION=28.5.0
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT

say()  { printf '\n\n######## %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
says() { # says <pattern>: the lines of apk.md at the commit that match, with their line numbers
  git show "$SHA:$DOC" | grep -n -E -- "$1" | cut -c1-240 | sed 's/^/  apk.md:/'
}
page() { # page <url>: fetch, print the status, leave plain text in $T/page.txt
  local code try
  : > "$T/page.html"
  for try in 1 2 3 4; do
    code=$(curl -sL -A 'Mozilla/5.0 (X11; Linux x86_64) docs-check' --max-time 60 -o "$T/page.html" -w '%{http_code}' "$1")
    [ "$code" = 200 ] && break; sleep 10
  done
  printf 'GET %s -> HTTP %s (try %s, %s)\n' "$1" "$code" "$try" "$(date -u +%FT%TZ)"
  python3 -I - "$T/page.html" > "$T/page.txt" <<'PY'
import html, re, sys
t = open(sys.argv[1], encoding='utf-8', errors='replace').read()
t = re.sub(r'(?is)<(script|style|noscript)\b.*?</\1>', ' ', t)
t = re.sub(r'(?i)<(br|/p|/li|/tr|/h[1-6]|/div|/td|/th|/pre|/dd|/dt)\b[^>]*>', '\n', t)
t = html.unescape(re.sub(r'<[^>]+>', '', t))
t = re.sub(r'[ \t\r\f\v]+', ' ', t)
sys.stdout.write(re.sub(r'\n\s*\n+', '\n', t))
PY
}
quote() { # quote <pattern> [max matches] [lines after]: matching lines of the fetched page
  if grep -q -i -E -- "$1" "$T/page.txt"; then grep -m"${2:-1}" -A"${3:-0}" -i -E -- "$1" "$T/page.txt" | cut -c1-330 | sed 's/^ */    > /'
  else note '    (NOT FOUND ON THE PAGE)'; fi
}
src() { # src <file> <first> <last>: numbered lines of a file in the eas-cli package
  sed -n "$2,$3p;$3q" "$T/eas/package/build/$1" | cut -c1-200 | awk -v n="$2" -v f="$1" '{ printf "    %s:%d: %s\n", f, n + NR - 1, $0 }'
}
help() { # help <command>: the lines of `eas <command> --help` that match a pattern
  (cd "$T" && bunx "eas-cli@$EAS_VERSION" "$1" --help 2>/dev/null) | grep -E -- "$2" | cut -c1-200 | sed 's/^/    /'
}

note "commit under proof: $SHA; $(date -u +%FT%TZ)"

say "G1  'Run Gradle from the Android project root, the directory that holds the gradlew wrapper'; assembleDebug; the output directory; the debug key"
says 'Run Gradle from|assembleDebug. writes|already signed with the debug key'
page https://developer.android.com/build/building-cmdline
quote 'navigate to the root of your' 1 3
quote 'This creates an APK named module_name-debug.apk' 1 4

say "G2  'A release build must be signed with your own key before a device accepts it'"
says 'must be signed with your own key|configures release signing'
quote 'must be signed with a' 1 4

say "G3  './gradlew installDebug builds and installs on the running emulator in one step'; 'Debug in the task name is the build variant'"
says 'installDebug. builds and installs|is the build variant'
quote 'Or to build the APK and immediately install' 1 5

say "G4  'In an Expo or React Native project that is the android/ directory, not the repository root'"
says 'In an Expo or React Native project'
page https://docs.expo.dev/build-reference/android-builds/
quote 'gradlew COMMAND in the android directory'
page https://reactnative.dev/docs/signed-apk-android
quote 'android/app/build\.gradle in your project folder'
quote 'can be found under android/app/build/outputs'

say "E1  'EAS builds an AAB for Android by default, and an AAB cannot be installed directly'; the four profile settings that produce an APK; eas build:run in the documentation"
says 'EAS builds an AAB|developmentClient: true|android.gradleCommand. that assembles'
page https://docs.expo.dev/build-reference/apk/
quote 'The default file format used when building Android apps'
quote '^ ?developmentClient to true'
quote '^ ?distribution to internal'
quote '^ ?android.buildType to apk'
quote '^ ?android.gradleCommand to'
quote 'run the eas build:run command at any time'
quote 'Pass the --latest flag'

say "E2  the eas-cli command surface the text names (eas-cli $EAS_VERSION, command help)"
note "$ bunx eas-cli@$EAS_VERSION --version"
(cd "$T" && bunx "eas-cli@$EAS_VERSION" --version 2>/dev/null) | sed 's/^/    /'
says 'eas build:list -p android|--git-commit-hash <sha>|eas build:download --build-id|eas build:run -p android --latest|eas build:view <id> --json'
note "-- eas build:list --help"
help build:list '^ +(-p, --platform|--status|--json|--non-interactive|--git-commit-hash|-e, --build-profile|--build-profile)'
note "-- eas build:view --help"
help build:view 'USAGE|\$ eas build:view|--json'
note "-- eas build:download --help"
help build:download '^ +(--build-id|--json|-p, --platform)|Download'
note "-- eas build:run --help"
help build:run '^ +(--latest|--id|-p, --platform|--simulator|--path|--url)|run simulator'

say "E3  the eas-cli package source: what build:download prints, and what build:run does to an emulator"
(cd "$T" && npm pack "eas-cli@$EAS_VERSION" --silent >/dev/null 2>&1 && mkdir eas && tar xzf "eas-cli-$EAS_VERSION.tgz" -C eas)
note "$ npm pack eas-cli@$EAS_VERSION; sha256sum eas-cli-$EAS_VERSION.tgz"
(cd "$T" && sha256sum "eas-cli-$EAS_VERSION.tgz") | sed 's/^/    /'
note "$ npm view eas-cli@$EAS_VERSION dist.shasum   (the registry's own SHA-1 for that tarball, against the file's)"
note "    $(npm view "eas-cli@$EAS_VERSION" dist.shasum 2>/dev/null)  registry"
note "    $(sha1sum "$T/eas-cli-$EAS_VERSION.tgz" | cut -d' ' -f1)  file"
note "-- 'prints Build downloaded to <path>; with --json it prints the path as {\"path\": \"...\"}'"
says 'Build downloaded to'
n=$(grep -n 'printJsonOnlyOutput)(jsonResults)' "$T/eas/package/build/commands/build/download.js" | head -1 | cut -d: -f1)
src commands/build/download.js "$((n - 6))" "$((n + 5))"
note "-- 'it installs with adb install -r -d, so runtime permissions are not granted' and 'starts its launcher activity'"
says 'adb install -r -d|starts its launcher'
n=$(grep -n '^async function installAppAsync' "$T/eas/package/build/run/android/emulator.js" | cut -d: -f1)
src run/android/emulator.js "$n" "$((n + 14))"
note "   (the activity it starts is the launchable-activity line of aapt dump badging:)"
n=$(grep -n 'launchable-activity' "$T/eas/package/build/run/android/aapt.js" | cut -d: -f1)
src run/android/aapt.js "$n" "$n"
note "-- 'it uses the first running emulator adb reports, with no flag to choose another'"
says 'first$|running emulator adb reports'
n=$(grep -n '^async function getRunningEmulatorsAsync' "$T/eas/package/build/run/android/adb.js" | cut -d: -f1)
src run/android/adb.js "$n" "$((n + 2))"
n=$(grep -n '^async function getFirstRunningEmulatorAsync' "$T/eas/package/build/run/android/adb.js" | cut -d: -f1)
src run/android/adb.js "$n" "$((n + 3))"
note "-- '(--simulator is iOS only)'"
n=$(grep -n 'The --simulator flag can only be used' "$T/eas/package/build/commands/build/run.js" | cut -d: -f1)
src commands/build/run.js "$((n - 1))" "$((n + 1))"
note "-- 'with no emulator running it prompts for an AVD to boot'"
n=$(grep -n '^async function selectEmulatorAsync' "$T/eas/package/build/run/android/emulator.js" | cut -d: -f1)
src run/android/emulator.js "$n" "$((n + 19))"
note "-- 'compare its git commit hash': the build record carries the field"
says 'git commit$|^ *hash with the commit'
n=$(grep -n 'gitCommitHash' "$T/eas/package/build/graphql/types/Build.js" | head -1 | cut -d: -f1)
src graphql/types/Build.js "$n" "$n"
n=$(grep -n 'gitCommitHash' "$T/eas/package/build/build/utils/formatBuild.js" | head -1 | cut -d: -f1)
src build/utils/formatBuild.js "$((n - 1))" "$n"
note "-- every one of these four commands needs a signed-in account and a project (none was run here):"
for c in list view download run; do
  n=$(grep -n 'static contextDefinition' "$T/eas/package/build/commands/build/$c.js" | cut -d: -f1)
  note "    commands/build/$c.js:$n: $(sed -n "$((n + 1)),$((n + 3))p" "$T/eas/package/build/commands/build/$c.js" | tr -s ' \n' ' ')"
done

say "E4  'A host with the Expo MCP server can list builds with its build_list tool'"
says 'build_list'
page https://docs.expo.dev/mcp/
quote '^ ?build_list' 1 1
quote '^ ?build_info' 1 1

say "A1  adb: install -r and -g, pm path, list packages, grant, revoke, am start -W -n, force-stop, and -s"
says 'replaces an installed copy|grants all runtime permissions at install|pm path. is the confirmation|pm list packages <text>'
page https://developer.android.com/tools/adb
quote '^ ?install \[options\] path' 1 0
quote '^ ?-r: Reinstall an existing app'
quote '^ ?-g: Grant all permissions listed'
quote '^ ?path package' 1 1
quote '^ ?list packages \[options\] filter' 1 1
quote '^ ?grant package_name permission' 1 2
quote '^ ?revoke package_name permission' 1 2
quote '^ ?start \[options\] intent' 1 1
quote '^ ?-W: Wait for launch to complete'
quote '^ ?-n component' 1 1
quote '^ ?force-stop package' 1 1
quote 'adb \[-d \| -e \| -s serial_number\] command'

say "A2  aapt2 dump: badging, packagename, permissions"
says 'dump badging app.apk|dump packagename|dump permissions'
page https://developer.android.com/tools/aapt2
quote '^ ?badging' 1 1
quote '^ ?packagename' 1 1
quote 'Prints the permissions extracted from the APK'

say "A3  the Monkey: -p confines it to the package, -c to a category"
says 'confines the Monkey'
page https://developer.android.com/studio/test/other-testing-tools/monkey
quote '^ ?-p <allowed-package-name>' 1 2
quote '^ ?-c <main-category>' 1 4

say "A4  'A runtime permission ... raises a system prompt when the app requests it'"
says 'raises a system prompt'
page https://developer.android.com/guide/topics/permissions/overview
quote 'The system permission prompt that appears' 1 1
quote 'Runtime permissions, also known as dangerous permissions' 1 5

say "R1  every URL in the file's sources list answers"
git show "$SHA:$DOC" | sed -n '/^sources:/,/^---$/p' | grep -o 'https://[^ )]*' | while read -r u; do
  for try in 1 2 3; do
    code=$(curl -sL -A 'Mozilla/5.0 (X11; Linux x86_64) docs-check' --max-time 60 -o /dev/null -w '%{http_code}' "$u"); [ "$code" = 200 ] && break; sleep 10
  done
  printf '  HTTP %s  %s\n' "$code" "$u"
done
note "URLs anywhere else in the file: $(git show "$SHA:$DOC" | awk 'f >= 2 { print } /^---$/ { f++ }' | grep -c -E 'https?://')"
say "end"
