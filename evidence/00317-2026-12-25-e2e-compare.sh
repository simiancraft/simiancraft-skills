#!/usr/bin/env bash
# Compares scene transcripts of the opening-e2e scripts captured at two commits, scene by scene, with
# what varies from run to run replaced by a placeholder: times in seconds, SHA-256 and commit hashes
# (40 and 12 characters), timestamps, millisecond log names, and temporary directory names. Header
# lines beginning `#` and the script's own name are left out. Everything else must match to count
# as the same lines.
#
#   00317-2026-12-25-e2e-compare.sh <later transcript> <earlier transcript> [<earlier transcript>...]
#
# The earlier transcripts are read as one, so scenes captured in two files can be compared with a
# later capture that holds them all.
set -u
new=$1; shift
norm() {
  sed -E -e '/^#/d' -e '/^\s*$/d' -e 's/[0-9]+\.[0-9] s/<T> s/g' -e 's/[0-9a-f]{64}/<sha256>/g' -e 's/[0-9a-f]{40}/<sha>/g' \
    -e 's/-[0-9]{13}\.log/-<ms>.log/g' -e 's/\b[0-9a-f]{12}\b/<sha12>/g' -e 's/20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/<time>/g' \
    -e 's/opening-e2e(-v[0-9])?\.sh/<script>/g' -e 's/world-[A-Za-z0-9]+/<world>/g'
}
scene() { awk -v want="$1" '/^================ /{on = ($2 == want)} on' "${@:2}" | norm; }
echo "# scene transcripts compared, run-to-run values apart"
echo "# later:   $new ($(grep -m1 -oE '[0-9a-f]{40}' "$new"))"
for f in "$@"; do echo "# earlier: $f ($(grep -m1 -oE '[0-9a-f]{40}' "$f"))"; done
echo
for name in $(grep -h '^================ ' "$new" | awk '{print $2}'); do
  a=$(mktemp); b=$(mktemp); scene "$name" "$@" > "$a"; scene "$name" "$new" > "$b"
  if [ ! -s "$a" ]; then echo "$name: not in the earlier transcripts"
  elif cmp -s "$a" "$b"; then echo "$name: the same $(wc -l < "$b") lines"
  else echo "$name: $(wc -l < "$a") lines earlier, $(wc -l < "$b") later; lines that differ (< earlier, > later):"; diff "$a" "$b" | grep '^[<>]' | cut -c1-220 | sed 's/^/    /'
  fi
  rm -f "$a" "$b"
done
