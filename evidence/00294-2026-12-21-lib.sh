# Helpers shared by the capture scripts for pull request 294. Sourced, never run.
# Needs: CHECKOUT (a checkout of the commit under proof), PORT (the emulator's console port),
# SCRATCH (a directory holding bin/adb-<port> and bin/maestro-<port>, one-line wrappers that
# add "-s emulator-<port>" and "--device emulator-<port>"; the skill says to add the serial
# when more than one device is attached, and other emulators share this host).
ADB=$SCRATCH/bin/adb-$PORT
MAESTRO=$SCRATCH/bin/maestro-$PORT
REF=skills/android-emulator-flow-evidence/references
HARNESS=skills/android-emulator-harness
# block <file> <heading pattern> [n]: print the n-th fenced bash block after the heading, from the file at HEAD.
block() {
  git -C "$CHECKOUT" show "HEAD:$1" | awk -v h="$2" -v n="${3:-1}" '
    $0 ~ h {on=1}
    on && /^```bash/ {c++; if (c==n) {inb=1; next}}
    inb && /^```/ {exit}
    inb {print}'
}
# r <command...>: print the command line, run it, print its exit status.
r() { printf '$ %s\n' "$*"; "$@"; local s=$?; printf '[exit %s]\n' "$s"; return $s; }
# sh_r <text>: the same for a line of shell text.
sh_r() { printf '$ %s\n' "$1"; bash -c "$1"; local s=$?; printf '[exit %s]\n' "$s"; return $s; }
redact() { sed -e "s#$SCRATCH#<scratch>#g" -e "s#$CHECKOUT#<checkout>#g" -e "s#$HOME#<home>#g" -e 's/\r$//'; }
now() { printf '%s' "${EPOCHREALTIME/./}" | cut -c1-13; }   # milliseconds
probe() { # probe <file>: the decode check of video.md, plus stream kinds and duration
  ffprobe -v error -count_frames -select_streams v:0 \
    -show_entries stream=codec_name,width,height,nb_frames,nb_read_frames \
    -of default=nw=1 "$1" 2>&1
  printf 'streams: %s\n' "$(ffprobe -v error -show_entries stream=codec_type -of csv=p=0 "$1" 2>/dev/null | tr '\n' ' ')"
  printf 'container: %s\n' "$(ffprobe -v error -show_entries format=format_name,duration,size -of default=nw=1 "$1" 2>/dev/null | tr '\n' ' ')"
}
