#!/bin/bash
# What plain git does with a remote that never answers: no check in the repository is involved.
# Usage: wait-probe.sh <port of a listener that accepts and never answers>
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 LC_ALL=C
cd "$(mktemp -d)" || exit 1
echo "git: $(git --version)"
measure() { # label, time limit in seconds, address
  local start end rc
  start=$(date +%s)
  timeout "$2" git ls-remote --heads "$3" refs/heads/x > out.txt 2> err.txt
  rc=$?
  end=$(date +%s)
  echo "scene $1"
  echo "  address: $3"
  echo "  time limit put on the command here: $2 s"
  echo "  exit code: $rc$([ "$rc" = 124 ] && echo ' (still waiting when the limit killed it)')"
  echo "  seconds taken: $((end - start))"
  echo "  stdout bytes: $(wc -c < out.txt)"
  echo "  stderr: $(tr '\n' '|' < err.txt)"
}
measure "W1: a listener that accepts and never answers" 90 "http://127.0.0.1:$1/o/r.git"
measure "W2: an address that drops every packet (192.0.2.1, a documentation address)" 400 "http://192.0.2.1:3128/o/r.git"
