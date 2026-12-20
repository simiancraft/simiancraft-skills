#!/usr/bin/env bash
# Claims sourced to installed tool help, from this host's real output. No device is used.
# Usage: bash help-check.sh   (after the variable block of prerequisites.md; here /tmp/reproof-228/env.sh)
. /tmp/reproof-228/env.sh
sec() { printf '\n== %s ==\n' "$1"; }
sec 'versions'
"$MAESTRO" --version 2>&1 | tail -1
"$ADB" version 2>&1 | head -2 | sed "s#$HOME#~#g"
java -version 2>&1 | head -1

sec '"$MAESTRO" --help (full)'
"$MAESTRO" --help 2>&1
sec 'judge: the device argument is optional, and --device exists'
"$MAESTRO" --help 2>&1 | grep -nE -- '--device|--udid|Usage' 

sec '"$MAESTRO" test --help (full)'
"$MAESTRO" test --help 2>&1
sec 'judge: -e/--env, --format, --output, --test-output-dir'
"$MAESTRO" test --help 2>&1 | grep -nE -- '-e, --env|--format|--output|--test-output-dir'
sec 'judge: every test option whose line mentions env or file (does any read a file of variables?)'
"$MAESTRO" test --help 2>&1 | grep -niE -- 'env|file' || echo '(no line matched)'

sec '"$MAESTRO" hierarchy --help (full)'
"$MAESTRO" hierarchy --help 2>&1
sec '"$MAESTRO" studio --help (full)'
"$MAESTRO" studio --help 2>&1

sec '"$ADB" help: exec-out, logcat, -s SERIAL'
"$ADB" help 2>&1 | grep -nE -- 'exec-out|logcat|^ *-s SERIAL' 
sec '"$ADB" help: every line mentioning exec (the grep above uses a dash-anchored pattern; this one is plain)'
"$ADB" help 2>&1 | grep -n -i 'exec' || echo '(no line matched)'
