#!/usr/bin/env bash
# Does a proxy take effect on an emulator booted with -no-window? Two boots of one disposable AVD:
# first with no proxy flag, setting the proxy through the console (`proxy set`); then with
# -http-proxy at launch, the path skills/android-emulator-harness/references/emulator-ui.md names.
# A listener on the host's loopback stands in for the proxy and logs the first line of every
# connection it receives. In each phase Android's networks are dropped and restored (airplane mode
# on, then off), which makes Android re-check its connectivity over HTTP and HTTPS; what reaches
# the listener in the next 25 seconds is counted. The listener answers nothing, so a proxied
# check fails and Android repeats it.
#
# Usage (inside a clone of the repository; needs an Android SDK with the API 34 google_apis x86_64
# image, KVM, and python3):
#   bash 00281-2026-12-20-proxy-probe-v2.sh <commit> [console-port] [listener-port]
# Version 2 differs from 00281-2026-12-20-proxy-probe.sh in step 0 alone: it prints the Settings row, the
# Proxy note, and the sentence after the limits list, which is where the file holds the proxy at 8f4c98f.
# It creates one AVD in a temporary directory, boots it twice, stops it by its own serial each
# time, and removes the directory. The listener binds 127.0.0.1 only and stops with the script.
# In the output the temporary directory prints as <work> and the home directory as <home>.
set -u
SHA="$1"; PORT="${2:-5566}"; LP="${3:-46230}"
REPO="$(pwd)"; SDKREAL="$(readlink -f "${ANDROID_HOME:-$HOME/Android/Sdk}")"
H=skills/android-emulator-harness
AVD=uiproxy
WORK="$(mktemp -d /tmp/emu-ui-proxy.XXXXXX)"; mkdir -p "$WORK/avd"
block() { git -C "$REPO" show "$SHA:$H/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }'; }
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
run()  { printf '$ %s\n' "$1"; eval "$1" 2>&1; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
log()  { # log <label>: how many connections the listener took since the last call, and the first eight
  local n; n=$(wc -l < "$WORK/listener.log")
  note "    listener log, $1: $n connections"
  head -8 "$WORK/listener.log" | sed 's/^/      /'
  [ "$n" -gt 8 ] && note "      ... and $(( n - 8 )) more; request methods among all $n: $(grep -o "first line: '[A-Z]*" "$WORK/listener.log" | sed "s/.*'//" | sort | uniq -c | tr -s ' \n' ' ')"
  : > "$WORK/listener.log"; }
guest() { # make Android open connections of its own: drop and restore its networks, which makes it re-check connectivity
  run '"$ADB" shell cmd connectivity airplane-mode enable; sleep 4; "$ADB" shell cmd connectivity airplane-mode disable; sleep 25; "$ADB" shell cmd connectivity airplane-mode'; }
boot() { # boot <extra emulator flags>
  local line
  line="$(block references/lifecycle.md 2 | sed -e "s/-avd harness/-avd $AVD/" -e "s/-port 5554/-port $PORT $1/" -e "s#/tmp/emulator.log#$WORK/emulator.log#")"
  printf '%s\n' "$line" | sed 's/^/| /'; eval "$line"
  eval "$(block references/lifecycle.md 3)"
  run '"$ADB" shell getprop sys.boot_completed'
}
cat > "$WORK/listener.py" <<'PY'
import socket, sys, threading, time
port, path = int(sys.argv[1]), sys.argv[2]
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.1', port)); s.listen(16)
def serve(c):
    c.settimeout(4)
    try: first = c.recv(300).split(b'\r\n')[0]
    except Exception: first = b'(nothing sent)'
    with open(path, 'a') as f: f.write('connection; first line: %r\n' % first.decode('latin-1'))
    c.close()
while True:
    c, _ = s.accept(); threading.Thread(target=serve, args=(c,), daemon=True).start()
PY
{
say "0. what this runs against"
note "commit under proof: $SHA; $(date -u +%FT%TZ)"
note "what the file at this commit says about the proxy:"
git -C "$REPO" show "$SHA:$H/references/emulator-ui.md" | grep -n -F -e '| Settings |' -e '`proxy set` is not in this list' | sed 's/^/  emulator-ui.md:/'
git -C "$REPO" show "$SHA:$H/references/emulator-ui.md" | grep -n -A8 -F '**Proxy.**' | sed 's/^/  emulator-ui.md:/'
eval "$(block references/prerequisites.md 1)"
run '"$EMU" -version | head -1'
export ANDROID_AVD_HOME="$WORK/avd" ANDROID_SERIAL="emulator-$PORT"; unset DISPLAY WAYLAND_DISPLAY
CREATE="$(block references/lifecycle.md 1 | grep AVDMGR | grep -v '^#' | sed "s/-n harness/-n $AVD/")"
eval "$CREATE" > /dev/null 2>&1
: > "$WORK/listener.log"
python3 -I "$WORK/listener.py" "$LP" "$WORK/listener.log" & LISTENER=$!
sleep 1
note "listener started on 127.0.0.1:$LP"
cd "$WORK" || exit 2

say "1. booted with -no-window and no proxy flag"
boot ""
run '"$ADB" emu avd windowtype'
note "-- before any proxy is set"
sleep 15; guest; log "no proxy set"
note "-- the console's proxy set"
run '"$ADB" emu proxy set 127.0.0.1:'"$LP"; sleep 2; log "the two seconds after proxy set"
guest; log "after proxy set"
run '"$ADB" emu proxy clear'; sleep 1; : > "$WORK/listener.log"
guest; log "after proxy clear"
run '"$ADB" -s emulator-'"$PORT"' emu kill'; sleep 8

say "2. booted with -no-window and -http-proxy 127.0.0.1:$LP at launch"
run '"$EMU" -help-http-proxy | head -4'
: > "$WORK/listener.log"
boot "-http-proxy 127.0.0.1:$LP"
sleep 15; log "from launch to fifteen seconds after boot"
guest; log "with -http-proxy at launch"
run '"$ADB" -s emulator-'"$PORT"' emu kill'; sleep 6

say "3. teardown"
kill "$LISTENER" 2>/dev/null
note "this run's serial in adb devices afterwards (count): $("$ADB" devices | grep -c "^emulator-$PORT")"
cd /; rm -rf "$WORK"
note "temporary directory removed: $([ -e "$WORK" ] && echo no || echo yes)"
} 2>&1 | sed -e "s#$SDKREAL#<sdk>#g" -e "s#$WORK#<work>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#<home>#g"
