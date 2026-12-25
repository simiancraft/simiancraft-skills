#!/bin/bash
# Recording stand-in: logs every call on one line, passes reads through to the real gh, refuses the rest.
line=$(printf '%s ' "$@" | tr '\n' ' ' | cut -c1-200)
refuse() { echo "REFUSED $line" >> "$GH_CALL_LOG"; exit 97; }
read_only=1
case "$1" in
  api)
    method=""; fields=0; graphql=0; prev=""
    for a in "$@"; do
      case "$prev" in -X|--method) method=$a;; esac
      case "$a" in
        -X?*) method=${a#-X};;
        --input) read_only=0;;
        -f|-F|--field|--raw-field) fields=1;;
        graphql) graphql=1;;
        *mutation*) [ "$graphql" = 1 ] && read_only=0;;
      esac
      prev=$a
    done
    if [ -n "$method" ] && [ "$method" != GET ]; then read_only=0; fi
    if [ "$graphql" = 0 ] && [ "$fields" = 1 ] && [ "$method" != GET ]; then read_only=0; fi;;
  issue|pr|run|repo|search|label)
    case "$2" in list|view|status|checks|diff|issues|prs) ;; *) read_only=0;; esac;;
  auth|--version|version) ;;
  *) read_only=0;;
esac
[ "$read_only" = 1 ] || refuse
echo "$line" >> "$GH_CALL_LOG"
exec "$REAL_GH" "$@"
