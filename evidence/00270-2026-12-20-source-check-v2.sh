#!/usr/bin/env bash
# shellcheck disable=SC2034
# (EMU, ADB, and SDKMGR are used inside the quoted lines that run() evals.)
# Check the guidance that references/prerequisites.md and references/lifecycle.md of
# android-emulator-harness changed or added against the primary source each file names: the
# installed tool's own output, the launcher scripts, the host's package database and man pages,
# and the cited documentation pages (fetched when this runs).
#
# Usage (inside a clone of the repository; needs a prepared host: Android SDK, JDK 17, Maestro):
#   bash 00270-2026-12-20-source-check-v2.sh <commit>
# Version 2 of 00270-2026-12-20-source-check.sh. S1 to S5 and S7 to S12 are unchanged. S6 no longer
# fetches reactnative.dev, which the file stopped citing, and S13 is new: the two SDK locations the
# variable block comment names, against the host and against Android's documentation.
# Reads only. The one thing it creates is a temporary directory of stand-in `java` wrappers,
# removed on exit. It starts no emulator and installs nothing.
set -u
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
REAL_JDK="${JAVA_HOME:-/usr/lib/jvm/java-17-openjdk-amd64}"
SDK="$ANDROID_HOME"; EMU="$SDK/emulator/emulator"; ADB="$SDK/platform-tools/adb"
CLT="$(ls -d "$SDK"/cmdline-tools/latest/bin 2>/dev/null || ls -d "$SDK"/cmdline-tools/*/bin 2>/dev/null | head -1)"
SDKMGR="$CLT/sdkmanager"; AVDMGR="$CLT/avdmanager"; MAESTRO="$HOME/.maestro/bin/maestro"
export JAVA_HOME="$REAL_JDK"; export PATH="$JAVA_HOME/bin:/usr/bin:/bin"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export ANDROID_AVD_HOME="$T/avd"; mkdir -p "$ANDROID_AVD_HOME"

say()  { printf '\n\n######## %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
run()  { printf '$ %s\n' "$1"; eval "$1"; }
page() { # page <url>: fetch, print the status, leave plain text in $T/page.txt
  local code
  local try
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
quote() {
  if grep -q -i -E -- "$1" "$T/page.txt"; then grep -m"${2:-1}" -A"${3:-0}" -i -E -- "$1" "$T/page.txt" | sed 's/^ */    > /'
  else note '    (NOT FOUND ON THE PAGE)'; fi
}

note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"
note "emulator $(sed -n 's/^Pkg.Revision=//p' "$SDK/emulator/source.properties"), platform-tools $(sed -n 's/^Pkg.Revision=//p' "$SDK/platform-tools/source.properties"), cmdline-tools $(sed -n 's/^Pkg.Revision=//p' "$CLT/../source.properties"), Maestro $("$MAESTRO" --version 2>/dev/null | tail -1), $(java -version 2>&1 | head -1)"

say "S1  prerequisites.md, the JDK bullet: both launchers run \$JAVA_HOME/bin/java when JAVA_HOME is set, and the java on PATH only when it is not"
note "-- the Maestro launcher, its 'Determine the Java command' part:"
awk '/# Determine the Java command to use to start the JVM./{p=1} p{print FNR": "$0} p&&/^fi$/{exit}' "$MAESTRO"
note "-- the avdmanager launcher, the same part:"
awk '/# Determine the Java command to use to start the JVM./{p=1} p{print FNR": "$0} p&&/^fi$/{exit}' "$AVDMGR"
note "-- live: JAVA_HOME names a directory with no java, while a working java 17 is first on PATH"
run 'JAVA_HOME=/nonexistent "$MAESTRO" --version 2>&1 | grep -m1 ERROR'
run 'JAVA_HOME=/nonexistent "$AVDMGR" list avd 2>&1 | grep -m1 ERROR'
note "-- live: two stand-in wrappers that record being called and then run the real java 17;"
note "   one is at \$JAVA_HOME/bin/java, the other is the first java on PATH"
mkdir -p "$T/home-jdk/bin" "$T/path-jdk"
printf '#!/bin/sh\necho "the JAVA_HOME java ran" >> "%s/which.log"\nexec "%s/bin/java" "$@"\n' "$T" "$REAL_JDK" > "$T/home-jdk/bin/java"
printf '#!/bin/sh\necho "the PATH java ran" >> "%s/which.log"\nexec "%s/bin/java" "$@"\n' "$T" "$REAL_JDK" > "$T/path-jdk/java"
chmod +x "$T/home-jdk/bin/java" "$T/path-jdk/java"
which_ran() { sort "$T/which.log" 2>/dev/null | uniq -c | sed 's/^ */    /'; rm -f "$T/which.log"; }
note '$ JAVA_HOME=<wrapper A> PATH=<wrapper B>:$PATH "$MAESTRO" --version'
JAVA_HOME="$T/home-jdk" PATH="$T/path-jdk:$PATH" "$MAESTRO" --version 2>&1 | tail -1; which_ran
note '$ env -u JAVA_HOME PATH=<wrapper B>:$PATH "$MAESTRO" --version'
env -u JAVA_HOME PATH="$T/path-jdk:$PATH" "$MAESTRO" --version 2>&1 | tail -1; which_ran
note '$ JAVA_HOME=<wrapper A> PATH=<wrapper B>:$PATH "$AVDMGR" list avd'
JAVA_HOME="$T/home-jdk" PATH="$T/path-jdk:$PATH" "$AVDMGR" list avd 2>&1 | tail -1; which_ran
note '$ env -u JAVA_HOME PATH=<wrapper B>:$PATH "$AVDMGR" list avd'
env -u JAVA_HOME PATH="$T/path-jdk:$PATH" "$AVDMGR" list avd 2>&1 | tail -1; which_ran

say "S2  prerequisites.md, the JDK bullet: Maestro 2.x exits with 'ERROR: Java 17 or higher is required' on an older Java, so a stale JAVA_HOME overrides a good PATH java"
note "-- the Maestro launcher's version gate:"
awk '/^JAVA_VERSION=/{p=1} p{print FNR": "$0} p&&/^fi$/{exit}' "$MAESTRO"
note "-- live, with a stand-in: no JDK older than 17 is installed on this host ($(ls /usr/lib/jvm | tr '\n' ' ')),"
note "   so JAVA_HOME points at a wrapper that answers the launcher's version probe with 8. The java on PATH is the real 17."
mkdir -p "$T/old-jdk/bin"
cat > "$T/old-jdk/bin/java" <<'SH'
#!/bin/sh
case "$*" in
  *JvmVersion*) echo 8 ;;
  *-version*)   echo 'openjdk version "1.8.0_392"' >&2 ;;
  *)            exit 1 ;;
esac
SH
chmod +x "$T/old-jdk/bin/java"
note '$ JAVA_HOME=<stand-in reporting Java 8> "$MAESTRO" --version; java -version'
JAVA_HOME="$T/old-jdk" "$MAESTRO" --version > "$T/old.out" 2>&1; code=$?; grep -m1 ERROR "$T/old.out"; note "    exit $code"; java -version 2>&1 | head -1
note "-- for comparison, the avdmanager launcher's gate with the same stand-in (the file names no message for avdmanager; shown for completeness):"
JAVA_HOME="$T/old-jdk" "$AVDMGR" list avd 2>&1 | head -1

say "S3  prerequisites.md, 'A JDK 17 or newer that every launcher resolves' names avdmanager and Maestro, not sdkmanager: what sdkmanager is in this SDK"
run 'file -b "$SDKMGR"'
run 'grep -c -E "JAVACMD|JAVA_HOME" "$SDKMGR"'
run 'grep -n -m1 "is the replacement for" "$SDKMGR" | cut -c1-200'
run 'grep -n -A2 "^add_package()" "$SDKMGR"'
note "(add_package is the only evidence here for the ';' form of the package path in lifecycle.md's sdkmanager line; that line was not run, see the walk transcript.)"

say "S4  prerequisites.md, KVM access: acceleration on Linux is KVM, and -accel-check is the check"
run '"$EMU" -help-accel'
run '"$EMU" -accel-check'
run 'ls -l /dev/kvm | cut -d" " -f1,3,4'
note "-- the symptom string, in the installed emulator binary (not reproduced: that needs a host without KVM access):"
run 'strings -a "$SDK/emulator/qemu/linux-x86_64/qemu-system-x86_64" | grep -m1 "requires hardware acceleration"'

say "S5  prerequisites.md, KVM access: which package ships sg"
run 'dpkg -S "$(command -v sg)"'
run 'apt-cache show util-linux-extra | grep -m2 -E "^(Package|Priority):"'
page https://packages.ubuntu.com/jammy/amd64/login/filelist
quote '^ ?/usr/bin/(sg|newgrp)$' 2
note "-- man pages on this host for the wrapper and its substitutes (gpasswd -a and sudo -g were not run: both need a password):"
run 'MANWIDTH=100 man newgrp | col -b | sed -n "/^SYNOPSIS/,/^OPTIONS/p" | grep -v -E "^(SYNOPSIS|OPTIONS|DESCRIPTION)$" | grep -E "newgrp \[|optional command|invoked after"'
run 'MANWIDTH=100 man gpasswd | col -b | grep -A1 -E "^ +-a, --add"'
run 'MANWIDTH=100 man sudo | col -b | grep -A2 -E "^ +-g group, --group=group"'
run 'MANWIDTH=100 man sudoers | col -b | tr -s " \t" " " | grep -m1 -B1 -A1 "minimal environment"'
run 'sudo --version 2>&1 | head -1'

say "S6  prerequisites.md, the variable block comments and the Maestro bullet: cited pages"
page https://developer.android.com/tools/variables
quote 'export ANDROID_HOME=' 1
quote '^ ?ANDROID_AVD_HOME$' 1 3
page https://developer.android.com/tools/sdkmanager
quote 'create a subdirectory called' 1 1
quote 'cmdline-tools/latest/bin/sdkmanager' 1
page https://docs.maestro.dev/maestro-cli/how-to-install-maestro-cli
quote 'JAVA_HOME environment variable points' 1
quote 'curl -fsSL' 1

say "S7  lifecycle.md, Choose an image: the image must suit the host CPU for VM acceleration"
page https://developer.android.com/studio/run/emulator-acceleration
quote '^ ?CPU Architecture$' 1 8

say "S8  lifecycle.md, Create an AVD: --force, -d, list device -c, delete avd, -list-avds"
run '"$AVDMGR" create avd 2>&1 | grep -E "^  -(f|d|k|n) " -A1'
run '"$AVDMGR" delete avd 2>&1 | grep -E "Deletes|-n --name"'
run '"$AVDMGR" list device -c | grep -n -x -E "pixel_3|pixel_6"'
run '"$EMU" -help-list-avds'
page https://developer.android.com/tools/avdmanager
quote 'list \[target\|device\|avd\] \[-c\]' 1 1

say "S9  lifecycle.md, Boot headless: -accel on, -port, -gpu, -no-snapshot (the installed emulator's help)"
run '"$EMU" -help-port'
run '"$EMU" -help-gpu'
run '"$EMU" -help-no-snapshot'
run '"$EMU" -help-no-window'
note "-- the -gpu mode names in the documentation:"
page https://developer.android.com/studio/run/emulator-acceleration
quote 'The following mode options are deprecated' 1 6
note "-- the -port range in the documentation, which differs from the installed help above:"
page https://developer.android.com/studio/run/emulator-commandline
quote 'The range is 5554 to' 1 1
quote 'Note that if the port value is not even' 1 2

say "S10 lifecycle.md, Wait for readiness: the device state is not a finished boot; the three animation scales"
page https://developer.android.com/tools/adb
quote 'device: The device is connected to the adb server' 1 3
quote 'Here.s an example serial number' 1
page https://developer.android.com/training/testing/espresso/setup
quote 'To avoid flakiness' 1 5
run '"$ADB" help 2>&1 | grep -E "^ -s SERIAL|^ emu COMMAND|^ wait-for"'

say "S11 lifecycle.md, Teardown: the console kill command"
page https://developer.android.com/studio/run/emulator-console
quote '^ ?kill:? Terminates' 2

say "S12 every URL in a sources: block of the three changed files answers"
for u in $(git show "${1:-HEAD}:skills/android-emulator-harness/SKILL.md" "${1:-HEAD}:skills/android-emulator-harness/references/prerequisites.md" "${1:-HEAD}:skills/android-emulator-harness/references/lifecycle.md" 2>/dev/null | awk '/^sources:/{s=1;next} /^---$/{s=0} s' | grep -o 'https://[^ )"]*' | sort -u); do
  for try in 1 2 3 4; do
    code=$(curl -sL -A 'Mozilla/5.0 (X11; Linux x86_64) docs-check' --max-time 60 -o /dev/null -w '%{http_code}' "$u")
    [ "$code" = 200 ] && break; sleep 10
  done
  printf '  HTTP %s  (try %s)  %s\n' "$code" "$try" "$u"
done
say "S13 prerequisites.md, the variable block comment: \$HOME/Android/Sdk (the Linux host this was verified on) and ~/Library/Android/sdk (macOS; the example in Android's variables documentation)"
note "-- the comment and the fallback line, as they stand at the commit:"
git show "${1:-HEAD}:skills/android-emulator-harness/references/prerequisites.md" | grep -n -E '^# (ANDROID_HOME is|Examples:)|^#   ~/Library|^export ANDROID_HOME=' | sed 's/^/    /'
note "-- the sources: entry 'ls \"\$HOME/Android/Sdk\"', from a shell with an empty environment (HOME, USER, and PATH=/usr/bin:/bin only):"
env -i HOME="$HOME" USER="${USER:-$(id -un)}" PATH=/usr/bin:/bin bash --noprofile --norc -c '
  echo "ANDROID_HOME on entry: ${ANDROID_HOME:-(unset)}"
  echo "\$ ls \"\$HOME/Android/Sdk\""
  ls "$HOME/Android/Sdk"
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
  echo "ANDROID_HOME after the fallback line: $ANDROID_HOME"
  SDK="$ANDROID_HOME"
  for f in emulator/emulator platform-tools/adb cmdline-tools/latest/bin/sdkmanager cmdline-tools/latest/bin/avdmanager; do
    if [ -x "$SDK/$f" ]; then echo "  executable  $SDK/$f"; else echo "  MISSING     $SDK/$f"; fi
  done
  echo "\$ ls -d \"\$HOME/Library/Android/sdk\""
  ls -d "$HOME/Library/Android/sdk" 2>&1
' | sed "s#$HOME#~#g"
note "-- the variables page: the heading its export example sits under, and the example"
page https://developer.android.com/tools/variables
grep -n -E '^ ?(Windows|macOS and Linux): |export ANDROID_HOME=|setenv ANDROID_HOME ' "$T/page.txt" | cut -c1-150 | sed 's/^/    > /'
note "   (the numbers are line numbers of the page's text; the example follows the 'macOS and Linux:' paragraph, and the page does not label the path as macOS only)"
note "-- the emulator command-line page, which SKILL.md and lifecycle.md cite: its uses of the same location"
page https://developer.android.com/studio/run/emulator-commandline
quote 'running on a Mac, the default' 1 2
quote '^ ?macOS and Linux - ' 1
note "-- a search of Android's documentation for the Linux location: occurrences in the full HTML of each page, read whole"
printf '    %-58s %6s %9s  %s  %s\n' page HTTP bytes 'Android/Sdk' 'Library/Android/sdk'
for u in tools/variables studio/install studio/intro/studio-config studio/intro/update studio/command-line tools tools/sdkmanager tools/avdmanager studio/run/emulator-commandline studio/run/emulator-acceleration studio/run/managing-avds; do
  for try in 1 2 3 4; do
    code=$(curl -sL -A 'Mozilla/5.0 (X11; Linux x86_64) docs-check' --max-time 60 -o "$T/sweep.html" -w '%{http_code}' "https://developer.android.com/$u")
    [ "$code" = 200 ] && break; sleep 10
  done
  printf '    %-58s %6s %9s  %11s  %19s\n' "developer.android.com/$u" "$code" "$(wc -c < "$T/sweep.html")" "$(grep -o -i '[^/ ]*/android/sdk' "$T/sweep.html" | grep -v -i -c '^Library/android/sdk$')" "$(grep -o 'Library/Android/sdk' "$T/sweep.html" | wc -l)"
done
git show "${1:-HEAD}:skills/android-emulator-harness/references/prerequisites.md" > "$T/sweep.html"
printf '    %-58s %6s %9s  %11s  %19s\n' "control: prerequisites.md at the commit" "-" "$(wc -c < "$T/sweep.html")" "$(grep -o -i '[^/ ]*/android/sdk' "$T/sweep.html" | grep -v -i -c '^Library/android/sdk$')" "$(grep -o 'Library/Android/sdk' "$T/sweep.html" | wc -l)"
note "   (control: the same two counts over the file under proof, which names \$HOME/Android/Sdk three times and ~/Library/Android/sdk twice)"
note "   (the 'Android/Sdk' column counts <parent>/android/sdk in any capitalisation whose parent is not Library. The Windows default,"
note "    which studio-config gives, is a third location:)"
page https://developer.android.com/studio/intro/studio-config
quote 'AppData.Local.Android.SDK by default' 1
note "end of source check"
