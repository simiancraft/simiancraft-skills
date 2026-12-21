#!/usr/bin/env bash
#
# Drive a list of routes on a connected Android emulator or device and capture
# the native accessibility tree of each, then analyze it.
#
#   APP_SCHEME=myapp ./sweep.sh <route-list> <outdir>
#
# The route list is one "url-path<TAB>label" per line. Labels become filenames,
# so keep them filesystem-safe.
#
# Prerequisites, none of which this script provisions (see SKILL.md):
#   - a device or emulator booted and visible to `adb devices`
#   - for a dev-client build, the JS bundler running and reachable
#     (`adb reverse tcp:<port> tcp:<port>`)
#   - the app installed and already past login and any onboarding gate
#
# Environment:
#   APP_SCHEME       required; the deep-link scheme of the app, without "://"
#   ADB              default `adb`
#   MAESTRO          default `maestro`
#   RUNNER           default `bun`; any TS runner works, e.g. RUNNER="npx tsx"
#   ANDROID_SERIAL   default `emulator-5554`; every adb call is pinned to it
#   BUNDLER_PORT     default 8081; re-reversed after an adb flush. Empty to skip
#   SETTLE_SECONDS   default 7; raise for slow screens
#   DENSITY          optional; px per dp, passed through to analyze.ts
#   TIMEOUT          default `timeout`; use `gtimeout` on macOS coreutils
#   MIN_TEXT_NODES   default 8; below this a capture is treated as mid-mount
#   RETRY_SECONDS    default 6; the wait before retrying a capture
#   ADB_FLUSH        default 0; 1 restarts the host's adb server when Maestro
#                    loses the device. That drops every adb client and reverse
#                    tunnel on the host, not only this sweep's, so it is opt-in
#   ALLOW_SAME_SCREEN default 0; 1 accepts a capture identical to the previous
#                    route's, for route lists that legitimately repeat a screen
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# No apostrophes in this message: inside ${VAR:?...} a single quote opens a
# quoted string that swallows the rest of the file, and bash then reports a
# syntax error dozens of lines later with no relation to the real cause.
: "${APP_SCHEME:?set APP_SCHEME to the deep-link scheme of the app, e.g. APP_SCHEME=myapp}"
ADB="${ADB:-adb}"
MAESTRO="${MAESTRO:-maestro}"
DEVICE="${ANDROID_SERIAL:-emulator-5554}"
RUNNER="${RUNNER:-bun}"
# No colon: an explicitly empty BUNDLER_PORT means skip the reverse.
BUNDLER_PORT="${BUNDLER_PORT-8081}"
SETTLE_SECONDS="${SETTLE_SECONDS:-7}"
DENSITY="${DENSITY:-}"
# Exported so analyze.ts flags a suspect capture at the same floor.
export MIN_TEXT_NODES="${MIN_TEXT_NODES:-8}"
RETRY_SECONDS="${RETRY_SECONDS:-6}"
ADB_FLUSH="${ADB_FLUSH:-0}"
ALLOW_SAME_SCREEN="${ALLOW_SAME_SCREEN:-0}"

# Fail on a missing tool now, with its name, rather than 40 routes into a run
# with every capture empty. `timeout` is GNU coreutils and is absent on a stock
# macOS; install coreutils (it arrives as `gtimeout`, so set TIMEOUT=gtimeout).
TIMEOUT="${TIMEOUT:-timeout}"
missing=0
for tool in "$ADB" "$MAESTRO" "$TIMEOUT"; do
  command -v "${tool%% *}" >/dev/null 2>&1 || { echo "missing required tool: ${tool%% *}" >&2; missing=1; }
done
command -v "${RUNNER%% *}" >/dev/null 2>&1 || { echo "missing TS runner: ${RUNNER%% *} (override with RUNNER=)" >&2; missing=1; }
[ "$missing" -eq 0 ] || exit 127

LIST="${1:?usage: sweep.sh <route-list> <outdir>}"
OUT="${2:?usage: sweep.sh <route-list> <outdir>}"
# Check the list before touching the output: under `set -u` without `-e`, a
# failed redirection does not stop the script, so a typo in the list's name
# would empty the accounting files and finish a sweep of nothing with exit 0.
[ -f "$LIST" ] && [ -r "$LIST" ] || { echo "cannot read the route list: $LIST" >&2; exit 2; }
case "$MIN_TEXT_NODES" in
  ''|*[!0-9]*) echo "MIN_TEXT_NODES must be a whole number, not: $MIN_TEXT_NODES" >&2; exit 2 ;;
esac

normalise() { printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '-'; }

# Labels become filenames, so two labels that normalise alike would overwrite
# or delete each other's reports, and an empty one would vanish from the
# accounting. Refuse the list before the first route rather than mid-sweep, and
# refuse a list with no routes, which would otherwise finish a sweep of nothing.
# Plain strings rather than an associative array: macOS ships Bash 3.2.
seen=$'\n'
bad=0
lineno=0
routes=0
while IFS=$'\t' read -r path label || [ -n "${path:-}" ]; do
  lineno=$((lineno + 1))
  [ -z "${path:-}" ] && continue
  routes=$((routes + 1))
  key="$(normalise "${label:-}")"
  first="$(printf '%s' "$seen" | awk -F'\t' -v k="$key" '"_" $1 == "_" k { print $2; exit }')"
  if [ -z "${label:-}" ]; then
    echo "route list line $lineno ($path) has no label" >&2; bad=1
  elif [ -n "$first" ]; then
    echo "route list line $lineno: label \"$label\" becomes $key, as line $first does" >&2; bad=1
  else
    seen="$seen$key"$'\t'"$lineno"$'\n'
  fi
done < "$LIST"
[ "$routes" -gt 0 ] || { echo "the route list has no routes: $LIST" >&2; exit 2; }
[ "$bad" -eq 0 ] || exit 2

mkdir -p "$OUT/hier" "$OUT/shot" "$OUT/json"
: > "$OUT/attempted.txt"
: > "$OUT/failed.txt"

# Print "<text nodes> <fingerprint>" for a capture, through the same runner as
# the analysis. A missing or unparseable file prints "0 none", so the caller can
# always compare the count as an integer.
capture_stats() {
  # shellcheck disable=SC2086 # RUNNER may be a command with arguments
  $RUNNER "$SCRIPT_DIR/analyze.ts" --stats "$1" 2>/dev/null || echo "0 none"
}

# Open a route by deep link. `adb shell` hands its arguments to a second shell
# on the device, so the URL is single-quoted for that shell too: unquoted, an
# `&` in a query string ends the command there and the rest of the URL is lost.
# `am start` exits 0 even when no activity handles the link, and says so only
# in its output, so read the output.
navigate() {
  local url out
  url="'$(printf '%s' "${APP_SCHEME}://$1" | sed "s/'/'\\\\''/g")'"
  out="$("$TIMEOUT" 30 "$ADB" -s "$DEVICE" shell am start -a android.intent.action.VIEW \
    -d "$url" 2>&1)" || return 1
  ! printf '%s' "$out" | grep -q '^Error'
}

# A dead "offline" device entry listed beside the live one makes Maestro report
# no emulator at all, while `adb devices` still looks healthy. Flushing the adb
# server clears it. This recurs mid-sweep, so with ADB_FLUSH=1 the sweep
# recovers rather than failing the route. kill-server is host-wide: every other
# adb session and reverse tunnel on the host goes with it, and only this
# device's bundler reverse is restored.
flush_adb() {
  echo "    adb registry stale, flushing"
  "$TIMEOUT" 20 "$ADB" kill-server >/dev/null 2>&1
  sleep 2
  nohup "$ADB" nodaemon server >/dev/null 2>&1 &
  for _ in $(seq 1 20); do
    [ "$("$TIMEOUT" 10 "$ADB" devices 2>/dev/null | grep -c 'device$')" -ge 1 ] && break
    sleep 3
  done
  # kill-server drops every reverse tunnel with it. A dev-client build that
  # loses the bundler keeps rendering, so without this the rest of the sweep
  # captures error screens and reports them as findings.
  if [ -n "$BUNDLER_PORT" ]; then
    "$TIMEOUT" 20 "$ADB" -s "$DEVICE" reverse "tcp:$BUNDLER_PORT" "tcp:$BUNDLER_PORT" >/dev/null 2>&1
  fi
}

# The previous accepted capture, to catch a deep link that left the screen as it
# was: auditing it again under the new route's name would report a screen that
# was never opened.
prev_fp=""
prev_label=""

# fd 3, because adb and maestro inside the loop body consume stdin and would
# otherwise swallow the rest of the route list after the first iteration. The
# second test keeps a last line that has no trailing newline, which `read`
# returns with a failing status; without it that route is never attempted.
while IFS=$'\t' read -r path label <&3 || [ -n "${path:-}" ]; do
  [ -z "${path:-}" ] && continue
  # Labels become filenames. A slash would write into a directory that does not
  # exist and drop the capture silently, so normalise rather than trust input.
  label="$(normalise "$label")"
  echo "--- $label ($path)"
  # Clear what an earlier sweep left under this label before recording the
  # attempt, so an interrupted run never counts the old report as this one's.
  rm -f "$OUT/json/$label.json" "$OUT/hier/$label.json" "$OUT/shot/$label.png"
  printf '%s\n' "$label" >> "$OUT/attempted.txt"

  ok=0
  why="no capture"
  for _attempt in 1 2 3; do
    if ! navigate "$path"; then
      why="the deep link did not open (am start reported an error)"
      sleep "$RETRY_SECONDS"
      continue
    fi
    sleep "$SETTLE_SECONDS"
    err="$OUT/hier/$label.err"
    if "$TIMEOUT" 90 "$MAESTRO" --device "$DEVICE" hierarchy > "$OUT/hier/$label.raw" 2>"$err" \
       && [ -s "$OUT/hier/$label.raw" ]; then
      # Maestro prints a "Running on <device>" banner to stdout on some runs.
      # It lands ahead of the JSON and silently corrupts the capture, which then
      # reads as a clean pass. Keep only from the first brace on.
      sed -n '/^{/,$p' "$OUT/hier/$label.raw" > "$OUT/hier/$label.json"
      rm -f "$OUT/hier/$label.raw"
      read -r n fp <<< "$(capture_stats "$OUT/hier/$label.json")"
      # A dump taken mid-mount has the app's nodes but no text, which looks
      # exactly like a screen with no labels. Settle and retry.
      if [ "${n:-0}" -lt "$MIN_TEXT_NODES" ]; then
        why="the capture stayed below $MIN_TEXT_NODES text nodes (mid-mount)"
        sleep "$RETRY_SECONDS"
        continue
      fi
      if [ "$ALLOW_SAME_SCREEN" != 1 ] && [ -n "$prev_fp" ] && [ "$fp" = "$prev_fp" ]; then
        why="the screen did not change from $prev_label"
        sleep "$RETRY_SECONDS"
        continue
      fi
      ok=1
      rm -f "$err"
      break
    fi
    why="maestro hierarchy failed"
    if grep -q "No running emulator found" "$err" 2>/dev/null; then
      if [ "$ADB_FLUSH" = 1 ]; then
        flush_adb
      else
        why="maestro found no device; ADB_FLUSH=1 restarts the host's adb server"
      fi
    fi
    sleep "$RETRY_SECONDS"
  done

  # Never leave a stale or absent report behind: anything consuming a sweep must
  # be able to tell "inspected, found nothing" from "never inspected".
  if [ "$ok" -ne 1 ]; then
    echo "    NOT INSPECTED after 3 attempts: $why"
    rm -f "$OUT/json/$label.json" "$OUT/hier/$label.json"
    printf '%s\n' "$label" >> "$OUT/failed.txt"
    continue
  fi
  prev_fp="$fp"
  prev_label="$label"

  # The screenshot is evidence, not the inspection, so a failed one is reported
  # and the route still counts. Clear both copies first, so a failure can never
  # leave the previous route's picture under this route's name.
  rm -f "$OUT/shot/$label.png"
  "$TIMEOUT" 30 "$ADB" -s "$DEVICE" shell rm -f /sdcard/_a11y.png >/dev/null 2>&1
  if ! { "$TIMEOUT" 30 "$ADB" -s "$DEVICE" shell screencap -p /sdcard/_a11y.png >/dev/null 2>&1 \
         && "$TIMEOUT" 30 "$ADB" -s "$DEVICE" pull /sdcard/_a11y.png "$OUT/shot/$label.png" >/dev/null 2>&1; }; then
    rm -f "$OUT/shot/$label.png"
    echo "    screenshot failed; the tree was still analyzed"
  fi

  # shellcheck disable=SC2086 # DENSITY is an optional bare argument
  if ! $RUNNER "$SCRIPT_DIR/analyze.ts" "$OUT/hier/$label.json" "$label" $DENSITY \
       > "$OUT/json/$label.json" || [ ! -s "$OUT/json/$label.json" ]; then
    echo "    NOT INSPECTED: the analyzer failed on the capture"
    rm -f "$OUT/json/$label.json"
    printf '%s\n' "$label" >> "$OUT/failed.txt"
    continue
  fi

  $RUNNER -e '
  const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  console.log(`    nodes=${r.appNodes} clickable=${r.clickables} text=${r.textNodes} errors=${r.errors} warnings=${r.warnings}`);
  ' "$OUT/json/$label.json"
done 3< "$LIST"

failed_n=$(wc -l < "$OUT/failed.txt" | tr -d ' ')
attempted_n=$(wc -l < "$OUT/attempted.txt" | tr -d ' ')
echo "=== sweep complete: $OUT ($attempted_n attempted, $failed_n never inspected) ==="
[ "$failed_n" -eq 0 ] || echo "!! $failed_n route(s) failed; see $OUT/failed.txt"
