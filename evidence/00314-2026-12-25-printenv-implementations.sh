#!/usr/bin/env bash
# Runs the presence checks the head renders for a configured CI environment under up to four
# `printenv` implementations (GNU coreutils and uutils where the host has them, and two compiled
# from source) and three shells, and, for contrast, the joined form the earlier commit rendered.
#
#   00314-2026-12-25-printenv-implementations.sh <checkout> <apple-printenv.c> <freebsd-printenv.c>
#
# <checkout> is a checkout of the commit under test with its dependencies installed; nothing in it
# is written. The two C files are the `printenv` sources of Apple's shell_cmds and of FreeBSD at
# pinned commits (the transcript prints where they come from and their SHA-256). They are compiled
# here, unmodified, with the host's C compiler and two shims: a `capsicum_helpers.h` whose two calls
# do nothing, and an empty `__FBSDID`. So those two rows show what each source does with its
# arguments on this host; they are not runs on macOS or FreeBSD. The busybox on the capture host
# has no printenv applet (`busybox printenv` answers "applet not found"), so busybox is here as a
# shell only.
#
# Each check runs as `env -i PATH=<a directory holding only that printenv> <shell> -c '<check>'`
# with the listed variables added. The output column is a byte count of stdout plus stderr, and
# whether a value appears in it; values are never printed.
set -u
CHECKOUT=$(cd "$1" && pwd); APPLE=$2; FREEBSD=$3
WORK=$(mktemp -d "${TMPDIR:-/tmp}/printenv-impl-XXXXXX")
FIRST=APP_REGION; SECOND=APP_STAGE_LINK
VALUE_ONE='value-one-of-the-probe'; VALUE_TWO='value-two-of-the-probe'

mkdir -p "$WORK/shim" "$WORK/bin/gnu" "$WORK/bin/uutils" "$WORK/bin/apple" "$WORK/bin/freebsd"
cat > "$WORK/shim/capsicum_helpers.h" <<'H'
static inline int caph_limit_stdio(void) { return 0; }
static inline int caph_enter(void) { return 0; }
H
cc -w -I"$WORK/shim" '-D__FBSDID(x)=' -o "$WORK/bin/apple/printenv" "$APPLE" || { echo "the Apple source did not compile" >&2; exit 2; }
cc -w -I"$WORK/shim" '-D__FBSDID(x)=' -o "$WORK/bin/freebsd/printenv" "$FREEBSD" || { echo "the FreeBSD source did not compile" >&2; exit 2; }
# The host's own: GNU coreutils and uutils, whichever of the two it has. Where the host's
# `printenv` is the uutils one, GNU's is looked for under the name `gnuprintenv`.
IMPLEMENTATIONS=""
host=$(readlink -f "$(command -v printenv)"); gnu=$(command -v gnuprintenv || true)
case "$("$host" --version 2>/dev/null | head -1)" in
  *uutils*) ln -s "$host" "$WORK/bin/uutils/printenv"; uutils=yes;;
  *GNU*) [ -n "$gnu" ] || gnu=$host;;
esac
if [ -n "$gnu" ]; then ln -s "$gnu" "$WORK/bin/gnu/printenv"; IMPLEMENTATIONS="gnu"; fi
[ -z "${uutils:-}" ] || IMPLEMENTATIONS="$IMPLEMENTATIONS uutils"
IMPLEMENTATIONS="$IMPLEMENTATIONS apple freebsd"

# The checks, from the head's own functions: the list, and the commands inside each rendered text.
mapfile -t CHECKS < <(cd "$CHECKOUT" && bun -e "
  const { ciEnvironmentChecks } = await import('./skills/fix-github-issue/lib/config.ts');
  const { reviewGateEnvironment } = await import('./skills/fix-github-issue/lib/pipeline.ts');
  const { gateText } = await import('./skills/prove-github-issue/lib/prove.ts');
  const project = { checkCommand: 'sh check.sh', installCommand: 'true', ciEnvironment: { $SECOND: '$VALUE_TWO', $FIRST: '$VALUE_ONE' } };
  const inText = (text) => [...text.matchAll(/\`(printenv [^\`]+)\`/g)].map((match) => match[1]);
  const list = ciEnvironmentChecks(project);
  const same = (other) => JSON.stringify(other) === JSON.stringify(list);
  if (!same(inText(reviewGateEnvironment(project))) || !same(inText(gateText(project, 'a'.repeat(40), ''))))
    throw new Error('a rendered text holds other commands than ciEnvironmentChecks returns');
  for (const check of list) console.log(check);
")
[ "${#CHECKS[@]}" -eq 2 ] || { echo "expected two checks, got ${#CHECKS[@]}" >&2; exit 2; }

# one <implementation> <shell> <command> <VAR=value>...: prints "exit N, M bytes[, a value printed]"
one() {
  local implementation=$1 shell=$2 command=$3; shift 3
  local out rc
  out=$(env -i PATH="$WORK/bin/$implementation" "$@" "$shell" -c "$command" 2>&1); rc=$?
  local said="exit $rc, $(printf %s "$out" | wc -c) bytes"
  case $out in *"$VALUE_ONE"*|*"$VALUE_TWO"*) said="$said, a value printed";; esac
  case $out in *usage:*) said="$said, a usage message";; esac
  printf %s "$said"
}
version() {
  case $1 in
    gnu) "$WORK/bin/gnu/printenv" --version | head -1;;
    uutils) "$WORK/bin/uutils/printenv" --version | head -1;;
    apple) echo "compiled from $(basename "$(dirname "$APPLE")")/printenv.c, sha256 $(sha256sum "$APPLE" | cut -d' ' -f1)";;
    freebsd) echo "compiled from $(basename "$(dirname "$FREEBSD")")/printenv.c, sha256 $(sha256sum "$FREEBSD" | cut -d' ' -f1)";;
  esac
}

{
  echo "# 00314-2026-12-25-printenv-implementations.sh at $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version); $(cc --version | head -1); $(uname -sm)"
  echo "# Apple source: https://github.com/apple-oss-distributions/shell_cmds/blob/153bc13a66b193982ede082170c127ca0cfbcb3b/printenv/printenv.c"
  echo "# FreeBSD source: https://github.com/freebsd/freebsd-src/blob/abdf2a711cabebc107a04fd286e441e2030827f0/usr.bin/printenv/printenv.c"
  echo "# shells: sh is $(readlink -f /bin/sh); bash $(bash --version | head -1 | sed 's/.*version //'); busybox sh is the ash of $(busybox | head -1 | cut -d' ' -f1-2)"
  echo
  echo "the checks the head renders for a config naming $SECOND and $FIRST (ciEnvironmentChecks, and the same commands inside the prover's and the reviewer's rendered text):"
  for check in "${CHECKS[@]}"; do echo "    $check"; done
  echo
  for implementation in $IMPLEMENTATIONS; do
    echo "===== printenv: $implementation ($(version $implementation)) ====="
    for shell in /bin/sh /usr/bin/bash "busybox-sh"; do
      if [ "$shell" = busybox-sh ]; then
        # busybox's own shell, reached by a path, so the PATH still holds only the printenv under test
        ln -sf "$(command -v busybox)" "$WORK/sh"; shell_path="$WORK/sh"
      else
        shell_path=$shell
      fi
      echo "  shell: $shell"
      echo "    both set:                 check 1: $(one $implementation "$shell_path" "${CHECKS[0]}" "$FIRST=$VALUE_ONE" "$SECOND=$VALUE_TWO"); check 2: $(one $implementation "$shell_path" "${CHECKS[1]}" "$FIRST=$VALUE_ONE" "$SECOND=$VALUE_TWO")"
      echo "    second missing:           check 1: $(one $implementation "$shell_path" "${CHECKS[0]}" "$FIRST=$VALUE_ONE"); check 2: $(one $implementation "$shell_path" "${CHECKS[1]}" "$FIRST=$VALUE_ONE")"
      echo "    first missing:            check 1: $(one $implementation "$shell_path" "${CHECKS[0]}" "$SECOND=$VALUE_TWO"); check 2: $(one $implementation "$shell_path" "${CHECKS[1]}" "$SECOND=$VALUE_TWO")"
      echo "    both missing:             check 1: $(one $implementation "$shell_path" "${CHECKS[0]}" "OTHER=x"); check 2: $(one $implementation "$shell_path" "${CHECKS[1]}" "OTHER=x")"
      echo "    both set to empty:        check 1: $(one $implementation "$shell_path" "${CHECKS[0]}" "$FIRST=" "$SECOND="); check 2: $(one $implementation "$shell_path" "${CHECKS[1]}" "$FIRST=" "$SECOND=")"
      echo "    a longer name set only:   check 1: $(one $implementation "$shell_path" "${CHECKS[0]}" "${FIRST}_OTHER=$VALUE_ONE"); check 2: $(one $implementation "$shell_path" "${CHECKS[1]}" "${SECOND}_OTHER=$VALUE_TWO")"
    done
    echo "  for contrast, the joined form of the earlier commit, \`printenv $FIRST $SECOND\`, under /bin/sh:"
    echo "    both set:                 $(one $implementation /bin/sh "printenv $FIRST $SECOND" "$FIRST=$VALUE_ONE" "$SECOND=$VALUE_TWO")"
    echo "    second missing:           $(one $implementation /bin/sh "printenv $FIRST $SECOND" "$FIRST=$VALUE_ONE")"
    echo
  done
} 2>&1 | sed -e "s#$WORK#<work>#g" -e "s#$CHECKOUT#<checkout>#g" -e "s#$HOME#<home>#g"
rm -r "$WORK/bin" "$WORK/shim"; rm -f "$WORK/sh"; rmdir "$WORK"
