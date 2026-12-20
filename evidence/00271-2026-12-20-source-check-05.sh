#!/usr/bin/env bash
# Check what skills/android-emulator-harness/references/apk.md says about Gradle, EAS, adb, aapt2,
# the Monkey, and permissions against the primary sources the file names in its `sources:` list:
# the cited documentation pages (fetched when this runs), the eas-cli command help, and the
# installed adb and aapt2 help.
#
# Usage (inside a clone of the repository; needs network access, curl, python3, bunx, and an
# Android SDK at $ANDROID_HOME or ~/Android/Sdk):
#   bash 00271-2026-12-20-source-check-05.sh <commit>
# Reads only. It downloads the pages into a temporary directory, which it removes. It runs no EAS
# command that talks to an account, and it starts no emulator.
# Third version, for the revised text: the eas-cli package source is no longer read (the text no
# longer cites it). Part E2 prints the four help texts whole, part E3 sets every sentence of the
# EAS text beside the help line or the page sentence it rests on, and part E5 lists what in the
# EAS text neither backs. A1 quotes adb help for -d.
# Fourth version: the text's "source commit" sentence no longer names build:view or a JSON field;
# it now rests on build:list --help (the --git-commit-hash filter, --limit, and --offset). E2 prints
# the three help texts the sources list names, the last block of E3 sets the new sentence beside
# the help lines, and E5 is rewritten for it. Nothing else differs from the third version.
# Fifth version: the "source commit" bullet no longer says a returned build "was made from that
# commit"; it now says what a match does and does not show, and quotes Expo's project-upload page.
# The last block of E3 prints the bullet to its end and the help lines as before; E6 is new and
# sets the bullet's two page statements beside the page, in its HTML form and its Markdown form,
# with a test that the words the bullet puts in quotation marks are on the page word for word;
# E5 is rewritten. R1 lists the body's URLs instead of counting them. Nothing else differs.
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

fullhelp() { # fullhelp <command>: the whole of `eas <command> --help`, kept in $T/help-<command>.txt
  (cd "$T" && bunx "eas-cli@$EAS_VERSION" "$1" --help 2>/dev/null) > "$T/help-$1.txt"
  sed 's/^/    | /' "$T/help-$1.txt"
}
inhelp() { # inhelp <command> <fixed string>: the help's lines that hold it, or a line saying it holds none
  if grep -q -F -- "$2" "$T/help-$1.txt"; then grep -n -F -- "$2" "$T/help-$1.txt" | cut -c1-200 | sed "s/^/    help $1:/"
  else note "    help $1: no line contains '$2'"; fi
}
lines() { # lines <first> <last>: those lines of apk.md at the commit
  git show "$SHA:$DOC" | sed -n "$1,$2p" | awk -v n="$1" '{ printf "  apk.md:%d: %s\n", n + NR - 1, $0 }'
}
at() { git show "$SHA:$DOC" | grep -n -F -- "$1" | head -1 | cut -d: -f1; }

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
quote 'The command also shows a list of available builds' 1 0
quote 'installation is complete, it will appear on the home screen'
quote 'Pass the --latest flag'

say "E2  the three eas commands' help, whole (eas-cli $EAS_VERSION)"
note "$ bunx eas-cli@$EAS_VERSION --version"
(cd "$T" && bunx "eas-cli@$EAS_VERSION" --version 2>/dev/null) | sed 's/^/    /'
for c in build:list build:download build:run; do
  note "\$ bunx eas-cli@$EAS_VERSION $c --help"
  fullhelp "$c"
done

say "E3  the EAS text, statement by statement, against that help and Expo's page"
A=$(at '### An EAS artifact'); B=$(at '## Know which build you have')
note "the section as it stands at the commit (apk.md lines $A to $((B - 1))):"
lines "$A" "$((B - 1))"
note ""
note "-- 'Find the build': eas build:list -p android --status finished --json --non-interactive; --git-commit-hash; --build-profile"
inhelp build:list '-p, --platform'
inhelp build:list 'errored|finished|canceled'
inhelp build:list '--json  '
inhelp build:list '--non-interactive  '
inhelp build:list '--git-commit-hash=<value>'
inhelp build:list '-e, --build-profile=<value>'
note "-- 'Download only': --build-id; 'downloads the build's application archive'; --non-interactive; --json"
inhelp build:download '--build-id=<value>'
inhelp build:download 'the application archive is downloaded'
inhelp build:download '--non-interactive  '
inhelp build:download '--json  '
inhelp build:download 'printed to stderr. Implies --non-interactive.'
note "-- 'The help does not say where the file is written':"
for w in 'path' 'director' 'saved' 'written' 'output' 'location' 'cache'; do inhelp build:download "$w"; done
note "-- 'Download and install': -p android --latest, or --id <id>"
inhelp build:run '-p, --platform'
inhelp build:run '--latest  '
inhelp build:run '--id=<value>'
note "-- 'downloads the build and installs it on the Android Emulator'; 'it shows a list of the project's builds to select from' (Expo's page, quoted under E1)"
note "-- 'No option names the Android device. --simulator takes an iOS simulator name or UDID, and nothing else in the list selects a target'"
inhelp build:run '--simulator=<value>'
note "    every flag build:run --help lists:"
grep -o -E -- '^ +(-[a-z], )?--[a-z-]+' "$T/help-build:run.txt" | tr -s ' ' | tr '\n' ';' | sed 's/^/     /'; echo
for w in 'emulator name' 'serial' 'device' 'avd' 'AVD'; do inhelp build:run "$w"; done
note "-- 'No option grants permissions'"
for w in 'permission' 'grant'; do inhelp build:run "$w"; done
note "-- 'There is no --non-interactive flag, unlike build:list and build:download'"
inhelp build:run 'non-interactive'
inhelp build:list '--non-interactive  '
inhelp build:download '--non-interactive  '
note "-- 'The help calls this running the build'"
inhelp build:run 'run simulator/emulator builds'
note "-- 'neither settles what is in the foreground when the command returns'"
for w in 'foreground' 'launch' 'start' 'open'; do inhelp build:run "$w"; done
note "    Expo's page, every line that holds 'launch', 'foreground', or 'opens' (count: $(grep -c -i -E 'launch|foreground|opens' "$T/page.txt"))"
note "-- 'Know which build you have', the source commit: the sentence as it stands, then the help lines it rests on"
S=$(at '**The source commit.**'); F=$(at '- **The file.**')
note "   (apk.md lines $S to $((F - 1)))"
lines "$S" "$((F - 1))"
note "   'eas build:list -p android --git-commit-hash <sha> --json --non-interactive':"
inhelp build:list '-p, --platform'
inhelp build:list '--git-commit-hash=<value>'
inhelp build:list '--json  '
inhelp build:list '--non-interactive  '
note "   'filter by the commit recorded with the build' and 'returns only builds created with that git commit hash' (the filter's description, which the help wraps over two lines):"
grep -n -A1 -F -- '--git-commit-hash=<value>' "$T/help-build:list.txt" | cut -c1-200 | sed 's/^/    help build:list:/'
note "   'The list is paged (--limit defaults to 10 and is capped at 50; --offset moves the start)':"
grep -n -A1 -F -- '--limit=<value>' "$T/help-build:list.txt" | cut -c1-200 | sed 's/^/    help build:list:/'
grep -n -A1 -F -- '--offset=<value>' "$T/help-build:list.txt" | cut -c1-200 | sed 's/^/    help build:list:/'
note "   'the help does not say whether a short one matches':"
for w in 'short' 'prefix' 'abbrev' 'full' 'partial' 'exact'; do inhelp build:list "$w"; done
note "   build:view, which an earlier text named, is not in the file at this commit: $(git show "$SHA:$DOC" | grep -c -F 'build:view') lines contain 'build:view'"
note "   'so a build it returns was made from that commit', which the last reviewed text said: $(git show "$SHA:$DOC" | tr '\n' ' ' | tr -s ' ' | grep -c -F 'was made from that commit') matches in the file at this commit"
note "   the sources entry for the eas help:"
says 'eas build:list, .*--help'

say "E6  the source commit: 'Under Expo's default upload you need not commit before a build, and the project archive \"includes uncommitted and untracked files, except the files that your ignore files exclude\"'"
says 'project-upload/'
note "-- the page, HTML form:"
page https://docs.expo.dev/build-reference/project-upload/
grep -o -i -E '<title[^>]*>[^<]*' "$T/page.html" | head -1 | sed -E 's/<title[^>]*>/    title: /'
quote 'You do not need to commit your changes before a build'
quote 'The project archive includes uncommitted and untracked files'
cp "$T/page.txt" "$T/upload.txt"
note "-- the page, Markdown form, from 'Version control workflows' to the end of 'Full Git workflow' (the page's own line numbers):"
code=$(curl -sL -A 'Mozilla/5.0 (X11; Linux x86_64) docs-check' --max-time 60 -o "$T/upload.md" -w '%{http_code}' https://docs.expo.dev/build-reference/project-upload.md)
note "GET https://docs.expo.dev/build-reference/project-upload.md -> HTTP $code ($(date -u +%FT%TZ)); $(grep -m1 '^modificationDate:' "$T/upload.md")"
awk '/^## Version control workflows/ { f = 1 } /^### No VCS workflow/ { f = 0 } f && NF { printf "    upload.md:%d: %s\n", NR, $0 }' "$T/upload.md" | cut -c1-330
note "-- are the words the bullet puts in quotation marks on the page word for word? (white space collapsed on both sides)"
git show "$SHA:$DOC" > "$T/apk.md"
python3 -I - "$T/apk.md" "$T/upload.txt" "$T/upload.md" <<'PY'
import re, sys
doc, html_text, md_text = (open(p, encoding='utf-8').read() for p in sys.argv[1:4])
ls = doc.splitlines()
a = next(i for i, l in enumerate(ls) if l.startswith('- **The source commit.**'))
z = next(i for i in range(a + 1, len(ls)) if ls[i].startswith('- **'))
bullet = ' '.join(l.strip() for l in ls[a:z])
quoted = re.findall(r'"([^"]+)"', bullet)
print(f'    quotations in the bullet: {len(quoted)}')
flat = lambda t: re.sub(r'\s+', ' ', t)
for q in quoted:
    print(f'    "{q}"')
    print(f'      in the HTML form: {q in flat(html_text)}; in the Markdown form: {q in flat(md_text)}')
    wrong = q.replace('uncommitted and untracked', 'committed and tracked')
    print(f'      control, the same words with "committed and tracked" put in: {wrong in flat(html_text)}; {wrong in flat(md_text)}')
PY
note "-- what the same page says that the bullet does not carry:"
quote 'Set cli.requireCommit to true in eas.json'
quote 'The project archive is a shallow Git clone of your last commit'
quote 'excludes the files that your .gitignore files list'
quote 'Set the EAS_NO_VCS environment variable to 1'
note "-- 'the commit recorded with the build': where the page and the help speak of the hash"
quote 'to read metadata, such as the current branch and the commit hash'
inhelp build:list 'git commit hash'

say "E5  what in the EAS text the help and the pages do not back"
note "  - 'the commit recorded with the build' and 'which commit hash the build was created with': the help says"
note "    builds are 'created with' a git commit hash, and the page says EAS CLI reads 'the commit hash' as metadata."
note "    Neither says in so many words that the hash kept with a build is the checkout's HEAD when the build was"
note "    started, or that the filter matches against that same value."
note "  - 'so a build made from a working directory with uncommitted changes can match the hash and still hold source"
note "    the commit does not' joins the page's two sentences to the help's filter. No build was made from a changed"
note "    working directory and then listed."
note "  - The help does not say how the hash is matched (whole or by prefix)."
note "  - 'so page through before concluding a build is not there' follows from --limit and --offset; that a filtered"
note "    list is paged the same way is the help's general wording for both flags, not an observation."
note "  - No eas command was run against an account here, so nothing above is an observation of a list, a download,"
note "    or an install."
note "    eas whoami on this host, output not shown: exit $( (cd "$T" && bunx "eas-cli@$EAS_VERSION" whoami >/dev/null 2>&1); echo $?)"

say "E4  'A host with the Expo MCP server can list builds with its build_list tool'"
says 'build_list'
page https://docs.expo.dev/mcp/
quote '^ ?build_list' 1 1
quote '^ ?build_info' 1 1

say "A1  adb: install -r and -g, pm path, list packages, grant, revoke, am start -W -n, force-stop, and -s"
says 'replaces an installed copy|grants all runtime permissions at install|pm path. counts only after|pm list packages <text>|lists .-d. for this|allow version code downgrade'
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
note "-- the installed adb's own help for install (the text quotes the -d line):"
ADB_BIN="${ANDROID_HOME:-$HOME/Android/Sdk}/platform-tools/adb"
"$ADB_BIN" help 2>&1 | sed -n "/^ install \[/,/^ uninstall/p" | grep -E "^ install \[|^ +-(r|d|g): " | sed 's/^/    adb help:/'
"$ADB_BIN" version | head -2 | sed 's/^/    /'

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
note "URLs below the frontmatter (line: URL), each of which should also be in the list above:"
git show "$SHA:$DOC" | awk '/^---$/ { f++; next } f >= 2 && /https?:\/\// { print NR ": " $0 }' | grep -o -E '^[0-9]+: |https?://[^ )]+' | paste -d' ' - - | sed 's/^/  /'

say "end"
