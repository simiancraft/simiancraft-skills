#!/usr/bin/env bash
# 00313-2026-12-25-revisit-trial-make-sheets.sh <parts dir> <seams.md of the checkout that rendered the parts> <out dir>
#
# Turns each `<name>.prompt.md` and `<name>.tracker.json` written by the trial test into one reading
# sheet: the instructions, then the methodology file, then what the REAL `gh` prints for the trunk
# and each child when it is pointed at a local server holding the fixture issues. The trunk is read
# with the command the instructions at the head name (`--json body,comments`); nothing is retyped.
# Needs: bun, gh, python3, and 00313-2026-12-25-tracker-server.ts beside this script. No request leaves the machine.
set -eu
parts=$1; seams=$2; out=$3
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"
tmp=$(mktemp -d /tmp/t3-sheets-XXXXXX)
mkdir -p "$tmp/cfg"
printf 'http_unix_socket: %s\n' "$tmp/sock" > "$tmp/cfg/config.yml"
export GH_CONFIG_DIR="$tmp/cfg" GH_TOKEN=placeholder GH_PROMPT_DISABLED=1 NO_COLOR=1
for prompt in "$parts"/*.prompt.md; do
  name=$(basename "$prompt" .prompt.md)
  state="$parts/$name.tracker.json"
  rm -f "$tmp/sock"
  bun "$here/00313-2026-12-25-tracker-server.ts" "$tmp/sock" "$state" > "$tmp/server.out" 2>&1 &
  server=$!
  for _ in $(seq 50); do [ -S "$tmp/sock" ] && break; sleep 0.1; done
  {
    cat "$prompt"
    printf '\n\n---\n\n'
    printf '%s\n\n' "You cannot run commands or open files in this session, and the repository's code cannot be read. What the methodology file named above holds, and what reading the tracker returns, is printed below, read just now: each heading is the command that was run and the text under it is everything that command printed. Reply with the contents of the answer file and nothing else: one JSON object, no code fence, no commentary."
    printf '### The methodology file (`references/seams.md`)\n\n'
    cat "$seams"
    printf '\n### `gh -R o/r issue view 10 --json body,comments`\n\n'
    gh -R o/r issue view 10 --json body,comments | cat
    for n in $(python3 -c 'import json,sys; print(" ".join(str(i["number"]) for i in json.load(open(sys.argv[1]))["issues"] if i["number"] != 10))' "$state"); do
      printf '\n### `gh -R o/r issue view %s --json number,title,state,stateReason,body,comments`\n\n' "$n"
      gh -R o/r issue view "$n" --json number,title,state,stateReason,body,comments | cat
    done
  } > "$out/$name.md"
  kill "$server" 2>/dev/null || true
  wait "$server" 2>/dev/null || true
done
rm -f "$tmp/sock" "$tmp/server.out" "$tmp/cfg/config.yml"; rmdir "$tmp/cfg" "$tmp"
ls "$out" | wc -l
