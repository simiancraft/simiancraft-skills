#!/usr/bin/env bash
# config-fault.sh <checkout>
#
# Starts the checkout's `fix.ts --issue 7` once per value of `stuckCheckMinutes`, from a new empty
# git repository whose config carries that value. A `gh` that answers nothing (exit 97) and agent
# CLIs that exit 99 are first on PATH, so nothing reaches GitHub and nothing can run; the point is
# only whether the config load refuses the value before anything else happens.
# Needs bash, git, and bun on PATH. The checkout prints as <checkout>, the temporary directory as <work>.
set -u
[ $# -eq 1 ] || { echo "usage: config-fault.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
WORK=$(mktemp -d)
BIN=$WORK/bin; REPO=$WORK/target-repo
mkdir -p "$BIN" "$REPO"
printf '#!/usr/bin/env bash\necho "stand-in gh: no tracker here" >&2\nexit 97\n' > "$BIN/gh"
for agent in codex claude agy; do printf '#!/usr/bin/env bash\nexit 99\n' > "$BIN/$agent"; done
chmod +x "$BIN"/*
/usr/bin/git -C "$REPO" init -q -b main
config() { # config <line to add at the top level, or empty>
  cat > "$REPO/fix-github-issue.config.ts" <<CONFIG
export default {
  maxPoints: 2,
  $1
  project: {
    name: 'fixture',
    repo: 'example-owner/fixture',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'the Fibonacci point scale',
    sharedServices: [],
    portBase: 46000,
    portSpan: 1000,
    pathAliases: [],
    sourceExtensions: ['.ts'],
    alwaysInvalidates: [],
    touchPaths: { migration: [], ci: [] },
    worktreeRoot: '../lanes',
  },
};
CONFIG
}
{
echo "config-fault: fix.ts started once per stuckCheckMinutes value"
echo "checkout commit: $(/usr/bin/git -C "$CHECKOUT" rev-parse HEAD)"
echo "bun $(bun --version)"
for value in '' '30' '0.5' '0' '-5' "'30'" 'Number.NaN' 'Number.POSITIVE_INFINITY' 'null' 'true'; do
  if [ -z "$value" ]; then config ''; label='(knob absent)'; else config "stuckCheckMinutes: $value,"; label="stuckCheckMinutes: $value"; fi
  echo
  echo "=== $label"
  echo '$ bun run <checkout>/skills/fix-github-issue/fix.ts --issue 7'
  out=$(cd "$REPO" && PATH="$BIN:$PATH" NO_COLOR=1 timeout 60 bun run "$CHECKOUT/skills/fix-github-issue/fix.ts" --issue 7 2>&1); rc=$?
  printf '%s\n' "$out" | head -6
  echo "exit code: $rc"
  echo "output says the config is invalid: $(printf '%s\n' "$out" | grep -c 'is invalid:')   names stuckCheckMinutes: $(printf '%s\n' "$out" | grep -c 'stuckCheckMinutes')"
done
} 2>&1 | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  /HH:MM:SS  /' -e 's/\x1b\[[0-9;]*m//g'
