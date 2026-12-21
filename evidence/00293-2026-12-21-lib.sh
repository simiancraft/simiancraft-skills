# Shared helpers for the pull request 293 walks. Sourced by each walk script.
# Needs PORT (the emulator's console port). Sample builds are read from $SAMPLES.
: "${PORT:?set PORT to the emulator console port}"
SDK="$HOME/Android/Sdk"
SAMPLES="${SAMPLES:-/tmp/issue-231-scratch}"
SCRATCH="${SCRATCH:-/tmp/proof-231}"
SERIAL="emulator-$PORT"
# The references write "$ADB" and "$MAESTRO" quoted, so each is one executable:
# a two-line wrapper that adds this run's serial (other emulators are attached).
ADB="$SCRATCH/bin/adb-$PORT"
MAESTRO="$SCRATCH/bin/maestro-$PORT"
AAPT2="$(ls "$SDK"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -1)"
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64

now() { printf '%s' "${EPOCHREALTIME/./}" | cut -c1-13; }   # milliseconds
T0=$(now)
ts() { printf '%6d ms' "$(( $(now) - T0 ))"; }

# r '<command>': print the command line literally, run it, print its exit code.
r() { printf '\n$ %s\n' "$1"; eval "$1"; printf '[exit %s]\n' "$?"; }
say() { printf '\n## %s\n' "$*"; }
note() { printf '   (%s)\n' "$*"; }

resumed() { "$ADB" shell dumpsys activity activities | grep ResumedActivity | tr -d '\r' | sed -E 's/ActivityRecord\{[0-9a-f]+ /ActivityRecord{<id> /; s/ t[0-9]+\}/ t<n>}/'; }
top() { "$ADB" shell dumpsys activity activities | grep -m1 topResumedActivity | tr -d '\r' | sed -E 's/.* u0 ([^ ]+) t[0-9]+\}.*/\1/'; }

# One line per hierarchy node that carries a text, a content description, or a resource id.
texts() {
  "$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null | python3 -I -c '
import sys,re
s=sys.stdin.read()
n=0
for m in re.finditer(r"<node [^>]*>",s):
    node=m.group(0)
    g=lambda k:(re.search(" "+k+"=\"([^\"]*)\"",node) or [None,""])[1]
    t,d,i,c,p,b=g("text"),g("content-desc"),g("resource-id"),g("class"),g("package"),g("bounds")
    if t or d or i:
        n+=1
        print("   %s | %s | text=%r desc=%r id=%r bounds=%s" % (p,c.split(".")[-1],t,d,i,b))
print("   (%d nodes with a text, a description, or an id)" % n)
'
}
shot() { "$ADB" exec-out screencap -p > "$OUT/$1.png"; printf '   (screenshot %s.png, %s bytes)\n' "$1" "$(stat -c %s "$OUT/$1.png")"; }

# wait_bundled <log> <count-before> <max-seconds>: poll for the count of Android Bundled lines to rise.
wait_bundled() {
  local log=$1 before=$2 max=${3:-60} i c
  for i in $(seq 1 $((max*4))); do
    c=$(grep -c 'Android Bundled' "$log")
    if [ "$c" -gt "$before" ]; then
      printf '   Bundled count rose %s -> %s after about %s s: %s\n' "$before" "$c" "$(awk "BEGIN{print $i/4}")" "$(grep 'Android Bundled' "$log" | tail -1 | sed 's/\x1b\[[0-9;]*m//g')"
      return 0
    fi
    sleep 0.25
  done
  printf '   Bundled count did NOT rise within %s s (still %s)\n' "$max" "$(grep -c 'Android Bundled' "$log")"
  return 1
}
bundled() { grep -c 'Android Bundled' "$1"; }

header() {
  echo "# $1"
  echo "# Commit under proof: $(git -C "$LANE" rev-parse HEAD)   date: $(date -u +%Y-%m-%dT%H:%MZ)"
  echo "# Emulator $("$SDK/emulator/emulator" -version | head -1 | sed 's/ (CL.*//'); serial $SERIAL; image $("$ADB" shell getprop ro.build.version.sdk | tr -d '\r') $("$ADB" shell getprop ro.product.cpu.abi | tr -d '\r') $("$ADB" shell getprop ro.build.flavor | tr -d '\r'); adb $("$SDK/platform-tools/adb" version | sed -n 2p); Maestro $("$HOME/.maestro/bin/maestro" --version 2>/dev/null | tail -1)"
  echo "# \$ADB and \$MAESTRO are wrappers that add this run's serial. Paths are printed as <samples>, <scratch>, <home>, and <checkout>; the host's LAN address as <lan-address>."
}
# The checkout under proof. In the capture runs this line held a fixed local path; it is the only line that differs.
LANE="${LANE:?set LANE to the checkout under proof}"
# Redact local paths and the LAN address from a finished transcript.
LAN="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
redact() { sed -e "s#$SAMPLES#<samples>#g" -e "s#$SCRATCH#<scratch>#g" -e "s#$LANE#<checkout>#g" -e "s#$HOME#<home>#g" -e "s#${LAN:-0.0.0.0.0}#<lan-address>#g" -e "s#$(printf '%s' "${LAN:-0.0.0.0.0}" | sed 's/\./%2E/g')#<lan-address>#g" -e 's/\x1b\[[0-9;]*[a-zA-Z]//g' -e 's/\r$//'; }
