#!/usr/bin/env bash
# Runs real seat turns with tools against a fixture tracker.
# usage: 00313-2026-12-25-seat-trial-run.sh <jobs file> <parts dir> <out dir> <tracker-server.ts> <new checkout> <old checkout> [<parallel>]
#
# A line of the jobs file is `<reader> <cell> <run>`; a reader is `claude:<model>` or
# `codex:<model>`, a cell is `<wording>-<seat>-<scene>`. For each line:
#   - the seat's instructions are the ones the trial test captured from the driver, with the two
#     placeholder paths put back to real ones: the skills collection is the checkout of that
#     wording (so `seams.md` is the file of that wording) and the project is an empty directory;
#   - a local server holds the scene's issues, and `gh` on the seat's PATH is a two-line shim
#     that appends its arguments to a log and then runs the real gh, which a private
#     GH_CONFIG_DIR points at that server. No request leaves the machine;
#   - the engine is started with the arguments the driver's `ENGINES` table gives it (claude:
#     `-p <prompt> --model <m> --dangerously-skip-permissions`; codex: `exec --cd <dir> --model <m>
#     --dangerously-bypass-approvals-and-sandbox --output-last-message <file> <prompt>`), plus
#     `--no-session-persistence` for claude and `--skip-git-repo-check --ephemeral` for codex so
#     that the trial leaves no saved session;
#   - what is kept: the answer file the seat wrote, the gh arguments it ran, and the server's
#     request log.
set -u
jobs=$1; parts=$2; out=$3; server=$4; newco=$5; oldco=$6; parallel=${7:-4}
realgh=$(command -v gh)
mkdir -p "$out"
export parts out server newco oldco realgh
xargs -P "$parallel" -L 1 bash -c '
  reader=$0; cell=$1; i=$2
  engine=${reader%%:*}; model=${reader#*:}
  wording=${cell%%-*}; rest=${cell#*-}; seat=${rest%%-*}
  keep="$out/$cell.$engine.$i"
  if [ -s "$keep.gh.log" ] || [ -s "$keep.answer.json" ]; then echo "$cell $reader $i kept"; exit 0; fi
  dir=$(mktemp -d /tmp/t3-seat-XXXXXX)
  mkdir -p "$dir/seat" "$dir/project" "$dir/cfg" "$dir/bin"
  printf "http_unix_socket: %s\n" "$dir/sock" > "$dir/cfg/config.yml"
  printf "#!/bin/sh\nprintf \"%%s\\\\n\" \"\$*\" >> \"%s\"\nexec \"%s\" \"\$@\"\n" "$dir/gh-argv.log" "$realgh" > "$dir/bin/gh"
  chmod +x "$dir/bin/gh"
  bun "$server" "$dir/sock" "$parts/$wording/$cell.tracker.json" "$dir/requests.log" > "$dir/server.out" 2>&1 &
  pid=$!
  for _ in $(seq 50); do [ -S "$dir/sock" ] && break; sleep 0.1; done
  co=$newco; [ "$wording" = old ] && co=$oldco
  prompt=$(sed "s#/work/skills-collection#$co#g; s#/work/project#$dir/project#g" "$parts/$wording/$cell.prompt.md")
  answer=loop-confirmation.json; [ "$seat" = carver ] && answer=loop-carving.json
  cd "$dir/seat" || exit 1
  export GH_CONFIG_DIR="$dir/cfg" GH_TOKEN=placeholder PATH="$dir/bin:$PATH"
  if [ "$engine" = claude ]; then
    timeout 900 claude -p "$prompt" --model "$model" --dangerously-skip-permissions --no-session-persistence > "$dir/engine.out" 2> "$dir/engine.err"
    rc=$?
  else
    timeout 900 codex exec --cd "$dir/seat" --model "$model" --dangerously-bypass-approvals-and-sandbox \
      --skip-git-repo-check --ephemeral --output-last-message "$dir/last-message.txt" "$prompt" > "$dir/engine.out" 2> "$dir/engine.err"
    rc=$?
  fi
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  [ -f "$dir/seat/$answer" ] && cp "$dir/seat/$answer" "$keep.answer.json"
  [ -f "$dir/gh-argv.log" ] && cp "$dir/gh-argv.log" "$keep.gh.log" || : > "$keep.gh.log"
  [ -f "$dir/requests.log" ] && cp "$dir/requests.log" "$keep.requests.log"
  ls -A "$dir/seat" > "$keep.files.txt"
  echo "$cell $reader $i exit $rc; answer file: $([ -f "$dir/seat/$answer" ] && echo written || echo MISSING); gh calls: $(wc -l < "$keep.gh.log")"
' < "$jobs"
