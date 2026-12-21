#!/usr/bin/env bash
# Mutation pass over the change, in a scratch checkout of the head. Each mutant is one edit to
# floor.ts or incident.ts (M9 puts floor.ts back to its content one commit earlier); the committed
# floor tests run against it, then the named rows of the scene, and the file is restored.
#
#   bash mutants.sh <scratch checkout of the head> <scene.ts> <dir holding the stand-in gh and claude>
set -u
checkout=$1; scene=$2; standins=$3
floor=skills/burn-down-github-issues/lib/floor/floor.ts
incident=skills/burn-down-github-issues/lib/floor/incident.ts
test=skills/burn-down-github-issues/lib/floor/floor.test.ts
cd "$checkout" || exit 2
echo "head: $(/usr/bin/git rev-parse HEAD)"
echo "tests as committed:"
NO_COLOR=1 timeout -s KILL 120 bun test "$test" 2>&1 | grep -E '^ *[0-9]+ (pass|fail)' | sed 's/^/  /'

judge() { # file, scenes to tally or ''
  local file=$1 scenes=$2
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

mutant() { # id, description, file, old, new, scenes
  local id=$1 what=$2 file=$3 old=$4 new=$5 scenes=$6
  echo
  echo "== $id: $what"
  OLD=$old NEW=$new python3 - "$file" <<'PY' || { echo "  NOT APPLIED"; return; }
import os, sys
p = sys.argv[1]; s = open(p).read(); old = os.environ['OLD']; new = os.environ['NEW']
if s.count(old) != 1: sys.exit(1)
open(p, 'w').write(s.replace(old, new))
PY
  judge "$file" "$scenes"
}

mutant M1 'the walk never refreshes ownership (the call removed)' "$floor" \
  "    this.refreshOwnership(new Set(incidents.map((incident) => incident.itemId)));" \
  "" 'S1|S2|S3'
mutant M2 'a verified item is kept (the newest-verdict test removed)' "$floor" \
  "    if (!entry || !REPAIR.has(entry.verdict)) continue;" \
  "" 'S1|S2|S7|S8'
mutant M3 'a closed incident is kept (the null test removed)' "$floor" \
  "    if (incident === null || incident?.withAPerson === false) continue;" \
  "    if (incident?.withAPerson === false) continue;" 'S3|S14'
mutant M4 'a handed-back incident is kept (the withAPerson test removed)' "$floor" \
  "    if (incident === null || incident?.withAPerson === false) continue;" \
  "    if (incident === null) continue;" 'S6'
mutant M5 'an unreadable tracker reads as no open incident (the catch answers null)' "$floor" \
  "    } catch {
      return undefined;
    }" \
  "    } catch {
      return null;
    }" 'S5|S13'
mutant M6 'the pure function drops an unreadable item (undefined treated as null)' "$floor" \
  "    if (incident === null || incident?.withAPerson === false) continue;" \
  "    if (incident == null || incident?.withAPerson === false) continue;" 'S5|S13'
mutant M7 'what the walk itself repaired is read back too (the settled filter removed)' "$floor" \
  "    const owned = [...this.withAPerson].filter((itemId) => !settled.has(itemId));" \
  "    const owned = [...this.withAPerson];" 'S1|S4'
mutant M8 'ownership is refreshed after the readout is built, not before' "$floor" \
  "    this.refreshOwnership(new Set(incidents.map((incident) => incident.itemId)));
    const stillPending = pending([...items.values()], readLedger(this.o.dir)).length;
    const readout = this.readout(entries, items, incidents, health, notes, stillPending);" \
  "    const stillPending = pending([...items.values()], readLedger(this.o.dir)).length;
    const readout = this.readout(entries, items, incidents, health, notes, stillPending);
    this.refreshOwnership(new Set(incidents.map((incident) => incident.itemId)));" 'S1'

echo
echo "== M9: floor.ts as it was one commit earlier (9edf0fb58999a80bb85cd7f6fd0dc4b85e1fc34a): the incident is looked up by title again"
/usr/bin/git show 9edf0fb58999a80bb85cd7f6fd0dc4b85e1fc34a:"$floor" > "$floor"
judge "$floor" 'S9|S10|S14'

mutant M10 'a recorded number is ignored (the by-number branch answers by title)' "$floor" \
  "      return known === undefined
        ? openIncidentFor(this.o.ctx, itemId)
        : incidentByNumber(this.o.ctx, known);" \
  "      return openIncidentFor(this.o.ctx, itemId);" 'S9|S10'
mutant M11 'an item with no number on record reads as no open incident (the title fallback removed)' "$floor" \
  "      return known === undefined
        ? openIncidentFor(this.o.ctx, itemId)
        : incidentByNumber(this.o.ctx, known);" \
  "      return known === undefined ? null : incidentByNumber(this.o.ctx, known);" 'S1|S3|S4|S9|S12'
mutant M12 'incidentByNumber answers for a closed incident (the state test removed)' "$incident" \
  "  if (row.state !== 'OPEN') return null;
" \
  "" 'S3|S14'
mutant M13 'incidentByNumber always reports a person (the label test removed)' "$incident" \
  "  if (row.state !== 'OPEN') return null;
  return {
    number: row.number,
    withAPerson: row.labels.some((label) => withAPersonOrTriage(label.name)),
  };" \
  "  if (row.state !== 'OPEN') return null;
  return {
    number: row.number,
    withAPerson: true,
  };" 'S6'
mutant M14 'incidentByNumber never reports a person' "$incident" \
  "  if (row.state !== 'OPEN') return null;
  return {
    number: row.number,
    withAPerson: row.labels.some((label) => withAPersonOrTriage(label.name)),
  };" \
  "  if (row.state !== 'OPEN') return null;
  return {
    number: row.number,
    withAPerson: false,
  };" 'S4|S9'
echo
echo "restored: $(/usr/bin/git status --short | wc -l) file(s) differ from the head"
