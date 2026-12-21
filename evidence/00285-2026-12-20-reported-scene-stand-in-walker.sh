#!/usr/bin/env bash
# A stand-in walker for the scene: no model runs. For the walker role it writes the verdict file the
# scene prepared into the checkout it was started in; any other role gets no answer.
set -u
printf 'walker-stand-in role=%s\n' "${LOOP_ROLE:-}" >> "$SCENE_STATE/calls.log"
if [ "${LOOP_ROLE:-}" = walker ]; then
  cp "$SCENE_STATE/walker-answer.json" ./walk-verdict.json
  exit 0
fi
exit 3
