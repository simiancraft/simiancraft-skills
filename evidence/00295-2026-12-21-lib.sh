# Helpers sourced by every capture script of pull request 295.
# Needs in the environment: LANE (a checkout of the repository), HEAD (the commit under proof),
# PORT (the console port of this script's own emulator), SCR (a scratch directory).
# $ADB and $MAESTRO are small scripts under $SCR/bin that run the installed adb and Maestro;
# the adb one adds `-s emulator-$PORT`, which is the references' own rule when more than one
# device is attached. The Maestro one tries again when a start never reached the device
# ("not connected") and logs each such start.
SERIAL=emulator-$PORT
export ANDROID_HOME=$HOME/Android/Sdk
export ADB=$SCR/bin/adb-$PORT MAESTRO=$SCR/bin/maestro-$PORT
T=skills/android-emulator-triage
SAMPLE=com.example.sampleplain
mkdir -p "$SCR/bin" "$SCR/work"
if [ ! -x "$ADB" ]; then
  cat > "$ADB" <<EOF
#!/bin/bash
echo "\$EPOCHREALTIME adb \$*" >> $SCR/work/calls-$PORT.log
exec $HOME/Android/Sdk/platform-tools/adb -s emulator-$PORT "\$@"
EOF
  cat > "$MAESTRO" <<EOF
#!/bin/bash
log=$SCR/work/maestro-$PORT.log
for try in 1 2 3 4; do
  out=\$(mktemp); s=\$EPOCHREALTIME
  $HOME/.maestro/bin/maestro "\$@" > "\$out" 2>&1; rc=\$?
  if grep -q "not connected" "\$out" && [ "\$KEEP_VOID" != 1 ]; then
    echo "\$s void start, try \$try: \$(grep -m1 'not connected' "\$out")" >> \$log; rm -f "\$out"; sleep 3; continue
  fi
  cat "\$out"; rm -f "\$out"; echo "\$s to \$EPOCHREALTIME maestro \$* -> exit \$rc" >> \$log; exit \$rc
done
echo "maestro: four starts in a row never reached the device"; exit 97
EOF
  chmod +x "$ADB" "$MAESTRO"
fi

show() { git -C "$LANE" show "$HEAD:$1"; }

# blk <file> <text of a heading line> <n>: the n-th fenced block under that heading, cut from
# the file at $HEAD. A line starting with # inside a fence is not a heading.
blk() {
  show "$1" | awk -v h="$2" -v n="$3" '
    /^```/ { if (!inf) { inf = 1; if (on) k++ } else inf = 0; next }
    !inf && /^#/ { on = (index($0, h) > 0); next }
    inf && on && k == n { print }'
}

say() { printf '\n===== %s\n' "$*"; }
note() { printf '      (%s)\n' "$*"; }
# r <command line>: print the line as typed, run it in this shell, print its exit code.
r() { printf '$ %s\n' "$1"; eval "$1"; local rc=$?; printf '[exit %s]\n' "$rc"; return $rc; }
# runblk <file>: print a block file, run it with bash from the current directory, print the exit code.
runblk() { sed 's/^/  | /' "$1"; echo "  ---- output"; bash "$1" 2>&1; echo "  ---- [exit $?]"; }

now_ms() { echo $(( ${EPOCHREALTIME/./} / 1000 )); }
top() { "$ADB" shell dumpsys activity activities | grep ResumedActivity | tr -d '\r' | sed 's/^ *//'; }
# nodes: one line per node that has a text, a content description, or a resource id.
nodes() {
  "$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null | python3 -I -c '
import sys, re
s = sys.stdin.read()
for m in re.finditer(r"<node [^>]*>", s):
    n = m.group(0)
    g = lambda k: (re.search(k + "=\"([^\"]*)\"", n) or [None, ""])[1]
    t, d, i, b, p = g("text"), g("content-desc"), g("resource-id"), g("bounds"), g("package")
    if t or d or i:
        print(f"{p} | text={t!r} desc={d!r} id={i!r} {b}")'
}
# tapid <resource-id or text>: tap the centre of the first node that carries it, through adb.
tapid() {
  local xy
  xy=$(nodes | python3 -I -c '
import sys, re
for l in sys.stdin:
    if ("id=%r" % sys.argv[1]) in l or ("text=%r" % sys.argv[1]) in l:
        b = list(map(int, re.findall(r"\d+", l.rsplit(" ", 1)[1]))); print((b[0] + b[2]) // 2, (b[1] + b[3]) // 2); break' "$1")
  [ -n "$xy" ] || { echo "tapid: no node $1"; return 1; }
  "$ADB" shell input tap $xy
}
# launch <package>: start the launcher activity and wait until the package is in front.
launch() {
  "$ADB" shell monkey -p "$1" -c android.intent.category.LAUNCHER 1 > /dev/null 2>&1
  local i; for i in $(seq 1 40); do top | grep -q "$1/" && break; sleep 0.5; done
}
# waitid <resource-id> [seconds]: wait until a node with that id is in the dump.
waitid() {
  local i; for i in $(seq 1 "${2:-30}"); do nodes | grep -q "id='$1'" && return 0; sleep 1; done
  echo "waitid: $1 never appeared"; return 1
}
booted() {
  local i; for i in $(seq 1 120); do
    [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && return 0; sleep 2
  done; return 1
}
header() {
  echo "# $1"
  echo "# commit under proof: $HEAD; captured $(date -u +%Y-%m-%dT%H:%MZ)"
  echo "# device: $SERIAL, an AVD made for this run (API 34 google_apis x86_64, pixel_6, -no-window)"
  echo "# emulator $("$ANDROID_HOME/emulator/emulator" -version 2>/dev/null | grep -oE 'version [0-9.]+' | head -1); $($HOME/Android/Sdk/platform-tools/adb version | head -1); Maestro $($HOME/.maestro/bin/maestro --version 2>/dev/null | tail -1)"
  echo "# \$ADB runs the installed adb with -s $SERIAL; \$MAESTRO runs the installed Maestro and repeats a start that never reached the device."
  echo "# Paths print as <checkout>, <scratch>, and ~. Blocks marked '  | ' are cut from the named file at the commit; '<serial>' and 'com.example.app' in them are filled in, and nothing else is changed unless a line says so."
}
