#!/usr/bin/env bash
# line-endings-and-identity.sh <checkout> <scene-probe.sh> <scene-probe-v2.ts.part> <commit> <scratch directory>
# Runs scene S05 of the probe alone (PROBE_ONLY=S05) three times, each under another global git
# configuration, and prints the scene as the probe wrote it. The local user and host names git
# prints when it has no identity are replaced by <user> and <host>.
set -u
checkout=$1 runner=$2 part=$3 commit=$4 scratch=$5
identity="$scratch/identity-only.gitconfig"
printf '[user]\n\tname = Probe\n\temail = probe@example.invalid\n' > "$identity"
one() {
  out="$scratch/s05-$1.txt"
  if [ "$2" = machine ]; then
    PROBE_ONLY=S05 bash "$runner" "$checkout" "$part" "$commit" "$out" > "$out.header" 2>&1
  else
    GIT_CONFIG_GLOBAL="$2" PROBE_ONLY=S05 bash "$runner" "$checkout" "$part" "$commit" "$out" > "$out.header" 2>&1
  fi
  echo "# bun test exit: $(grep -c '^# bun test exit: 0' "$out.header" | sed 's/1/0/;t;s/.*/not 0/')"
  sed -E "s/got '[^@']*@[^']*\.\(none\)'/got '<user>@<host>.(none)'/" "$out"
  echo
}
cd "$checkout" || exit 2
echo "# checkout HEAD: $(git rev-parse HEAD)"
echo "# lane.ts blob $(git hash-object skills/fix-github-issue/lib/lane.ts); resume.ts blob $(git hash-object skills/fix-github-issue/lib/resume.ts)"
echo "# test file: lane-work.test.ts at $commit plus the probe ($(sha256sum < "$part" | cut -c1-64)); git $(git --version | cut -d' ' -f3), bun $(bun --version)"
echo
echo "## 1. the capturing machine's global configuration (core.autocrlf=$(git config --global --get core.autocrlf || echo unset))"
one machine machine
echo "## 2. GIT_CONFIG_GLOBAL names a file holding only user.name and user.email (no core.autocrlf)"
one identity "$identity"
echo "## 3. GIT_CONFIG_GLOBAL=/dev/null (no identity: git cannot make a commit)"
one none /dev/null
