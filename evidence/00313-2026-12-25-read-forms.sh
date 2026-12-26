#!/usr/bin/env bash
# 00313-2026-12-25-read-forms.sh <tracker-server.ts> <state.json>
#
# What a seat gets from each way of reading a trunk, with gh's output piped (not a terminal):
#   1. the real tracker: issue 165 of simiancraft/simiancraft-skills (read-only), and
#   2. a fixture thread served by 00313-2026-12-25-tracker-server.ts to the same gh binary.
# For each form it prints whether the issue's body and each comment's id are in the output.
set -u
server=$1; state=$2
REPO=simiancraft/simiancraft-skills
echo "gh: $(gh --version | head -1)"
has() { if printf '%s' "$1" | grep -qF -- "$2"; then echo yes; else echo no; fi; }
report() { # <label> <output> <body probe> <ids...>
  local label=$1 out=$2 probe=$3; shift 3
  local n=0 found=0
  for id in "$@"; do n=$((n+1)); [ "$(has "$out" "$id")" = yes ] && found=$((found+1)); done
  printf '  %-34s %7s bytes; first line starts: %-22s body text present: %-3s comment ids present: %s of %s\n' \
    "$label" "$(printf '%s' "$out" | wc -c)" "$(printf '%s' "$out" | head -1 | cut -c1-20)" "$(has "$out" "$probe")" "$found" "$n"
}
echo
echo "1. Issue 165 of $REPO"
json=$(gh -R "$REPO" issue view 165 --json body,comments | cat)
echo "  top-level keys of --json body,comments: $(printf '%s' "$json" | python3 -c 'import json,sys; print(", ".join(json.load(sys.stdin).keys()))')"
echo "  keys of one comment:                    $(printf '%s' "$json" | python3 -c 'import json,sys; print(", ".join(json.load(sys.stdin)["comments"][0].keys()))')"
echo "  body: $(printf '%s' "$json" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["body"]))') characters; comments: $(printf '%s' "$json" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["comments"]))')"
ids=$(printf '%s' "$json" | python3 -c 'import json,sys; print(" ".join(c["id"] for c in json.load(sys.stdin)["comments"]))')
probe=$(printf '%s' "$json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["body"].split("\n")[0][:60])')
rest=$(gh api "repos/$REPO/issues/165/comments" --paginate --jq '.[].node_id' | tr '\n' ' ')
echo "  comment ids, --json comments:   $ids"
echo "  node_id, REST comment listing:  $rest"
[ "$(echo $ids)" = "$(echo $rest)" ] && echo "  the two lists are equal: yes" || echo "  the two lists are equal: NO"
echo "  each form, piped:"
report "--json body,comments" "$json" "$probe" $ids
report "--comments" "$(gh -R "$REPO" issue view 165 --comments | cat)" "$probe" $ids
report "(plain)" "$(gh -R "$REPO" issue view 165 | cat)" "$probe" $ids
echo
echo "2. A fixture thread ($(basename "$state")), the same gh pointed at a local server"
tmp=$(mktemp -d /tmp/read-forms-XXXXXX); mkdir -p "$tmp/cfg"
printf 'http_unix_socket: %s\n' "$tmp/sock" > "$tmp/cfg/config.yml"
bun "$server" "$tmp/sock" "$state" "$tmp/requests.log" > "$tmp/server.out" 2>&1 &
pid=$!
for _ in $(seq 50); do [ -S "$tmp/sock" ] && break; sleep 0.1; done
export GH_CONFIG_DIR="$tmp/cfg" GH_TOKEN=placeholder
fids=$(python3 -c 'import json,sys; print(" ".join(c["id"] for i in json.load(open(sys.argv[1]))["issues"] if i["number"]==10 for c in i["comments"]))' "$state")
fprobe=$(python3 -c 'import json,sys; print([i for i in json.load(open(sys.argv[1]))["issues"] if i["number"]==10][0]["body"].split("\n")[1][:50])' "$state")
fjson=$(gh -R o/r issue view 10 --json body,comments | cat)
echo "  top-level keys of --json body,comments: $(printf '%s' "$fjson" | python3 -c 'import json,sys; print(", ".join(json.load(sys.stdin).keys()))')"
echo "  keys of one comment:                    $(printf '%s' "$fjson" | python3 -c 'import json,sys; print(", ".join(json.load(sys.stdin)["comments"][0].keys()))')"
echo "  each form, piped:"
report "--json body,comments" "$fjson" "$fprobe" $fids
report "--comments" "$(gh -R o/r issue view 10 --comments | cat)" "$fprobe" $fids
report "(plain)" "$(gh -R o/r issue view 10 | cat)" "$fprobe" $fids
echo "  (an id counted under --comments is one that a record comment quotes as the cite of a withdrawn row; no comment is printed with its own id)"
echo "  requests the local server answered: $(wc -l < "$tmp/requests.log")"
kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
rm -f "$tmp/sock" "$tmp/server.out" "$tmp/requests.log" "$tmp/cfg/config.yml"; rmdir "$tmp/cfg" "$tmp"
