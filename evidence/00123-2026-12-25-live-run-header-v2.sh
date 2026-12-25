#!/bin/bash
# Start the burndown driver as a dry run and print the run header it writes.
#
#   live-run-header-v2.sh <project checkout> <loop.ts to start> <label> [NAME=value ...]
#
# Second version: any NAME=value after the label is placed in the environment of the driver, and
# of nothing else here. EXTRA_MASK may hold one more sed expression for printed paths.
#
# The driver is started with its working directory in <project checkout>, whose
# burn-down-github-issues.config.ts must already point `worktreeRoot` at a directory of its own,
# so the run writes its log and lock there and not beside any other run. The run is killed four
# seconds in. `gh` is a recording stand-in
# first on PATH (GH_CALL_LOG, REAL_GH) that passes reads through and refuses everything else.
# Paths are printed as <project>, <skill checkout>, and <runs>.
set -u
project=$(cd "$1" && pwd -P); loop=$2; label=$3; shift 3
skill_root=$(cd "$(dirname "$loop")" && /usr/bin/git rev-parse --show-toplevel 2>/dev/null || true)
runs=$(cd "$project" && env "$@" bun -e 'const c=(await import(process.cwd()+"/burn-down-github-issues.config.ts")).default; const {resolve,dirname}=await import("node:path"); const common=Bun.spawnSync(["/usr/bin/git","rev-parse","--path-format=absolute","--git-common-dir"]).stdout.toString().trim(); console.log(resolve(dirname(common), c.project.worktreeRoot, "runs"));')
mask() { sed -e "s#${runs}#<runs>#g" -e "s#${project}#<project>#g" ${skill_root:+-e "s#${skill_root}#<skill checkout>#g"} -e "s#$(dirname "$(dirname "$(dirname "$loop")")")#<copy>#g" ${EXTRA_MASK:+-e "$EXTRA_MASK"} -e 's/\x1b\[[0-9;]*m//g' -e 's/run pid [0-9]* started [0-9TZ:.-]*/run pid <pid> started <time>/'; }
console=$(mktemp); : > "$GH_CALL_LOG"
before=0; [ -f "$runs/driver.log" ] && before=$(wc -l < "$runs/driver.log")
echo "== $label"
echo "project checkout HEAD: $(cd "$project" && /usr/bin/git rev-parse HEAD)"
if [ -n "$skill_root" ] && (cd "$(dirname "$loop")" && /usr/bin/git ls-files --error-unmatch -- . >/dev/null 2>&1); then
  echo "driver file: tracked, in a checkout at $(cd "$(dirname "$loop")" && /usr/bin/git rev-parse HEAD)$([ "$skill_root" = "$project" ] && echo ' (the project checkout)' || echo ' (not the project checkout)')"
elif [ -n "$skill_root" ]; then
  echo "driver file: inside the project checkout, in a directory git does not track"
else
  echo "driver file: in a directory outside any git repository"
fi
for assignment in "$@"; do echo "driver environment: $(echo "$assignment" | mask)"; done
echo "\$ bun $(echo "$loop" | mask) --dry-run"
{ (cd "$project" && env "$@" timeout -s KILL 4 bun "$loop" --dry-run > "$console" 2>&1); rc=$?; } 2>/dev/null
echo "[killed after 4 seconds; exit $rc]"
echo "-- console, through the base line"
awk '{print} /base .* \| last /{exit}' "$console" | mask
echo "-- lines naming the skill commit: console $(grep -c 'skill commit' "$console"), driver.log (this run) $(tail -n +$((before+1)) "$runs/driver.log" 2>/dev/null | grep -c 'skill commit')"
echo "-- the same line in driver.log"
tail -n +$((before+1)) "$runs/driver.log" 2>/dev/null | grep 'skill commit' | mask
echo "-- gh calls during the run: $(grep -vc '^REFUSED' "$GH_CALL_LOG") reads passed through, $(grep -c '^REFUSED' "$GH_CALL_LOG") refused as not a read"
echo
rm -f "$console"
