#!/usr/bin/env bash
# Does a build made from a working directory with uncommitted changes carry the commit's hash and
# source the commit does not hold? `eas build` needs a signed-in Expo account, so it is not run.
# This calls the functions eas-cli runs before the upload (see the .js beside this script) on a
# small Git repository made here, and compares the copy they produce with the commit.
#
# Usage (needs node, npm, and git):
#   bash 00271-2026-12-20-eas-archive-probe.sh
# It installs eas-cli into a temporary directory and makes the repository in another; both are
# removed on exit. It reads no Expo account and sends nothing over the network after the install.
# This is the installed tool observed locally. It is not a source apk.md cites, and it is not a
# build: no archive was uploaded and no build record was read back.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
EAS_VERSION=28.5.0
T="${EAS_INSTALL_DIR:-$(mktemp -d)}"; W="$(mktemp -d)"
if [ -n "${EAS_INSTALL_DIR:-}" ]; then trap 'rm -rf "$W"' EXIT; else trap 'rm -rf "$T" "$W"' EXIT; fi
run()  { printf '$ %s\n' "$1"; eval "$1"; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
note() { printf '%s\n' "$*"; }
probe() { node "$HERE/00271-2026-12-20-eas-archive-probe.js" "$T/node_modules/eas-cli/build" "$@" 2>&1 | grep -v '^$'; }
listing() { (cd "$1" && find . -path ./.git -prune -o -type f -print | sort | while read -r f; do printf '    %s  %s\n' "$(sha256sum < "$f" | cut -c1-12)" "$f"; done); }
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=probe GIT_AUTHOR_EMAIL=probe@example.invalid GIT_COMMITTER_NAME=probe GIT_COMMITTER_EMAIL=probe@example.invalid
export GIT_AUTHOR_DATE='2026-01-01T00:00:00Z' GIT_COMMITTER_DATE='2026-01-01T00:00:00Z'
{
if [ ! -d "$T/node_modules/eas-cli" ]; then
  (cd "$T" && printf '{"name":"eas-probe","private":true}\n' > package.json && npm i "eas-cli@$EAS_VERSION" --no-audit --no-fund --ignore-scripts --silent)
fi
note "eas-cli $(node -p "require('$T/node_modules/eas-cli/package.json').version"), node $(node --version), $(git --version); $(date -u +%FT%TZ)"

note ""
note "### 1. a repository with one commit"
mkdir "$W/repo" && cd "$W/repo" || exit 2
git init -q -b main .
printf 'export const screen = "committed";\n' > App.js
printf '{"name":"probe"}\n' > package.json
printf 'ignored.log\n' > .gitignore
git add -A && git commit -q -m 'one commit'
run 'git rev-parse HEAD'
run 'git ls-tree -r --name-only HEAD'
run 'git status --porcelain'

note ""
note "### 2. the default workflow on the clean tree: the hash, the dirty flag, and the copy eas-cli would archive"
probe "$W/copy-clean"
note "  files in the copy (SHA-256 of each, first 12 hex digits; .git left out):"
listing "$W/copy-clean"
note "  the same listing of the commit's own tree (git archive HEAD):"
mkdir "$W/tree" && git archive HEAD | tar -x -C "$W/tree" && listing "$W/tree"

note ""
note "### 3. change the working directory without committing: one tracked file edited, one file added, one ignored file added"
printf 'export const screen = "NOT COMMITTED";\n' > App.js
printf 'export const extra = true;\n' > Untracked.js
printf 'noise\n' > ignored.log
run 'git status --porcelain --ignored'
run 'git rev-parse HEAD'

note ""
note "### 4. the default workflow on that tree"
probe "$W/copy-dirty"
note "  files in the copy:"
listing "$W/copy-dirty"
run "diff -r -q -x .git '$W/tree' '$W/copy-dirty'"
run "cat '$W/copy-dirty/App.js'"
run "git -C '$W/copy-dirty' rev-parse HEAD"
run "git -C '$W/copy-dirty' status --porcelain"

note ""
note "### 5. the same tree with requireCommit (the full Git workflow)"
probe "$W/copy-require" requireCommit

note ""
note "### 6. what eas-cli sends as build metadata, and what its build query asks for (package text, eas-cli $EAS_VERSION)"
grep -n -E 'gitCommitHash|gitCommitMessage|isGitWorkingTreeDirty|hasUncommittedChangesAsync|\? false' "$T/node_modules/eas-cli/build/build/metadata.js" | sed 's#^#    build/metadata.js:#'
note "  fields named 'git...' in the build fragment eas-cli's build queries ask for (graphql/types/Build.js), and the query build:list runs:"
grep -n -i -E '^ +(git|isGit)[A-Za-z]*$' "$T/node_modules/eas-cli/build/graphql/types/Build.js" | sed 's#^#    graphql/types/Build.js:#'
note "  lines of that file that contain 'Dirty': $(grep -c 'Dirty' "$T/node_modules/eas-cli/build/graphql/types/Build.js")"
grep -n -E 'viewBuildsOnAppAsync|\.\.\.BuildFragment$' "$T/node_modules/eas-cli/build/graphql/queries/BuildQuery.js" | sed 's#^#    graphql/queries/BuildQuery.js:#'
grep -n -E 'viewBuildsOnAppAsync|printJsonOnlyOutput\)' "$T/node_modules/eas-cli/build/build/queries.js" | sed 's#^#    build/queries.js:#'
note ""
note "### end"
} 2>&1 | sed -e "s#$T#<eas-install>#g" -e "s#$W#<tmp>#g" -e "s#$HERE#<scripts>#g" -e "s#$HOME#<home>#g"
