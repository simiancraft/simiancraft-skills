#!/usr/bin/env bash
# Mutation pass over the change, in a scratch checkout of the head. Each mutant is one edit to
# skills/burn-down-github-issues/lib/floor/floor.ts; the committed floor tests run against it, then
# (for mutants given a scene) the before/after scene runs against it, and the file is restored.
#
#   bash mutants.sh <scratch checkout of the head> <scene.ts> <dir holding the stand-in gh and claude>
set -u
checkout=$1; scene=$2; standins=$3
file=skills/burn-down-github-issues/lib/floor/floor.ts
test=skills/burn-down-github-issues/lib/floor/floor.test.ts
cd "$checkout" || exit 2
echo "head: $(/usr/bin/git rev-parse HEAD)"
echo "tests as committed:"
NO_COLOR=1 timeout -s KILL 120 bun test "$test" 2>&1 | grep -E '^ *[0-9]+ (pass|fail)' | sed 's/^/  /'

mutant() { # id, description, python replace expression (old, new), scenes to tally or ''
  local id=$1 what=$2 old=$3 new=$4 scenes=$5
  echo
  echo "== $id: $what"
  OLD=$old NEW=$new python3 - "$file" <<'PY' || { echo "  NOT APPLIED"; return; }
import os, sys
p = sys.argv[1]; s = open(p).read(); old = os.environ['OLD']; new = os.environ['NEW']
if s.count(old) != 1: sys.exit(1)
open(p, 'w').write(s.replace(old, new))
PY
  /usr/bin/git diff --stat -- "$file" | tail -1 | sed 's/^/  edit:/'
  local out; out=$(NO_COLOR=1 timeout -s KILL 120 bun test "$test" 2>&1)
  echo "$out" | grep -E '^ *[0-9]+ (pass|fail)' | sed 's/^/  /'
  echo "$out" | grep -E '^\(fail\)' | sort -u | sed 's/ \[[0-9.]*ms\]$//; s/^/  /'
  if echo "$out" | grep -qE '^ *0 fail'; then echo "  committed tests: SURVIVED"; else echo "  committed tests: killed"; fi
  if [ -n "$scenes" ]; then
    local tally
    tally=$(SCENE_STATE=$(mktemp -d) PATH="$standins:$PATH" timeout -s KILL 240 bun "$scene" 2>&1 | sed -n '/^TALLY/,$p' | grep -E "^($scenes) ")
    echo "  scene rows ($scenes), \"parked for you\" lines per walk:"
    echo "$tally" | sed 's/^/    /'
  fi
  /usr/bin/git checkout -q -- "$file"
}

mutant M1 'the walk never refreshes ownership (the call removed)' \
  "    this.refreshOwnership(new Set(incidents.map((incident) => incident.itemId)));" \
  "" 'S1|S2|S3'
mutant M2 'a verified item is kept (the newest-verdict test removed)' \
  "    if (!entry || !REPAIR.has(entry.verdict)) continue;" \
  "" 'S1|S2|S7|S8'
mutant M3 'a closed incident is kept (the null test removed)' \
  "    if (incident === null || incident?.withAPerson === false) continue;" \
  "    if (incident?.withAPerson === false) continue;" 'S3'
mutant M4 'a handed-back incident is kept (the withAPerson test removed)' \
  "    if (incident === null || incident?.withAPerson === false) continue;" \
  "    if (incident === null) continue;" 'S6'
mutant M5 'an unreadable tracker reads as no open incident (the catch answers null)' \
  "    } catch {
      return undefined;
    }" \
  "    } catch {
      return null;
    }" 'S5'
mutant M6 'the pure function drops an unreadable item (undefined treated as null)' \
  "    if (incident === null || incident?.withAPerson === false) continue;" \
  "    if (incident == null || incident?.withAPerson === false) continue;" 'S5'
mutant M7 'what the walk itself repaired is read back too (the settled filter removed)' \
  "    const owned = [...this.withAPerson].filter((itemId) => !settled.has(itemId));" \
  "    const owned = [...this.withAPerson];" 'S1|S4'
mutant M8 'ownership is refreshed after the readout is built, not before' \
  "    this.refreshOwnership(new Set(incidents.map((incident) => incident.itemId)));
    const stillPending = pending([...items.values()], readLedger(this.o.dir)).length;
    const readout = this.readout(entries, items, incidents, health, notes, stillPending);" \
  "    const stillPending = pending([...items.values()], readLedger(this.o.dir)).length;
    const readout = this.readout(entries, items, incidents, health, notes, stillPending);
    this.refreshOwnership(new Set(incidents.map((incident) => incident.itemId)));" 'S1'
echo
echo "restored: $(/usr/bin/git status --short | wc -l) file(s) differ from the head"
