#!/bin/bash
# Loads a module through a symbolic link under the installed runtimes and prints what ran.
#
#   bash real-load-through-link.sh
#
# Three trees in a new temporary directory, each run under bun (files named .ts) and under node
# (files named .mjs). In every tree src/user imports ./alias.<ext>, and src/feature.<ext> prints
# "src/feature ran".
#   A  src/alias.<ext> is a link to template (no ending) in the same directory; template imports ./feature
#   B  src/alias.<ext> is a link to ../lib/template; lib/template imports ./feature; there is no lib/feature.<ext>
#   C  as B, and lib/feature.<ext> exists and prints "lib/feature ran"
# Nothing here reads the repository; it shows which file a runtime reads an import from when the
# importing file was reached through a link.
set -u
root=$(mktemp -d /tmp/real-load-XXXXXX)
echo "bun $(bun --version); node $(node --version)"
tree() { # tree <name> <ext> <where template is, from src> <lib feature: yes|no>
  local dir="$root/$1-$2" ext=$2
  mkdir -p "$dir/src" "$dir/lib"
  printf 'import "./alias.%s";\nconsole.log("src/user ran");\n' "$ext" > "$dir/src/user.$ext"
  printf 'console.log("src/feature ran");\n' > "$dir/src/feature.$ext"
  local at="$dir/src/template"
  [ "$3" = "../lib/template" ] && at="$dir/lib/template"
  printf 'import "./feature.%s";\nconsole.log("template ran");\n' "$ext" > "$at"
  ln -s "$3" "$dir/src/alias.$ext"
  [ "$4" = yes ] && printf 'console.log("lib/feature ran");\n' > "$dir/lib/feature.$ext"
  echo "$dir"
}
run() { # run <label> <runtime> <dir> <ext>
  local out rc
  out=$(cd "$3" && timeout 30 "$2" "src/user.$4" 2>&1); rc=$?
  echo "$1 under $2: exit $rc"
  printf '%s\n' "$out" | sed "s#$root#<tmp>#g" | grep -v '^$' | head -6 | sed 's/^/    /'
}
for ext in ts mjs; do
  runtime=bun; [ "$ext" = mjs ] && runtime=node
  run "A (template beside the link, imports ./feature)" $runtime "$(tree A $ext template no)" $ext
  run "B (template in lib, imports ./feature, no lib/feature)" $runtime "$(tree B $ext ../lib/template no)" $ext
  run "C (template in lib, imports ./feature, lib/feature exists)" $runtime "$(tree C $ext ../lib/template yes)" $ext
done
find "$root" -type f -delete; find "$root" -type l -delete; find "$root" -depth -type d -empty -delete
