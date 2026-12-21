#!/usr/bin/env bash
# Text and pointer checks for skills/android-emulator-triage.
# usage: text-and-pointers.sh <checkout> <base> <head>
# Reads both commits only through git (show, ls-tree, diff); the working tree is never read.
# The checkout path is printed as <checkout>.
set -u
CO="$1"; BASE="$2"; HEAD="$3"
g() { git -C "$CO" "$@"; }
T=skills/android-emulator-triage
H=skills/android-emulator-harness/SKILL.md
FILES="SKILL.md references/build-failures.md references/runtime-failures.md references/automation-failures.md references/logging.md"
pass=0; fail=0
ok()  { pass=$((pass+1)); echo "PASS  $*"; }
bad() { fail=$((fail+1)); echo "FAIL  $*"; }
chk() { if [ "$1" = "$2" ]; then ok "$3 (read: $1)"; else bad "$3 (read: $1, wanted: $2)"; fi; }

echo "text and pointer checks; checkout=<checkout> base=$BASE head=$HEAD"
echo "git $(git --version | awk '{print $3}'), bash ${BASH_VERSION}, $(python3 -I --version 2>&1)"
echo

echo "## 1. Extent of the change"
g diff --numstat "$BASE" "$HEAD"
echo "-- changed paths, with status:"
g diff --name-status "$BASE" "$HEAD"
n_changed=$(g diff --name-only "$BASE" "$HEAD" | wc -l)
n_outside=$(g diff --name-only "$BASE" "$HEAD" | grep -cvE "^(README\.md|$H|$T/)")
chk "$n_changed" 7 "seven paths changed"
chk "$n_outside" 0 "no changed path outside README.md, the harness SKILL.md, and $T/"
n_ios=$(g diff --name-only "$BASE" "$HEAD" | grep -ciE '(^|/)ios|android-emulator-mask-testing')
chk "$n_ios" 0 "no changed path names ios or android-emulator-mask-testing"
n_new=$(g diff --name-status "$BASE" "$HEAD" | grep -c "^A")
chk "$n_new" 5 "five files are new (status A)"
for d in android-emulator-mask-testing ios-simulator ios-simulator-triage ios-simulator-flow-evidence expo-ios-simulator expo-android-emulator; do
  a=$(g rev-parse "$BASE:skills/$d" 2>/dev/null); b=$(g rev-parse "$HEAD:skills/$d" 2>/dev/null)
  if [ -n "$a" ] && [ "$a" = "$b" ]; then ok "skills/$d is the same tree at base and head ($a)"; else bad "skills/$d tree differs or is absent (base: $a, head: $b)"; fi
done
for f in references/apk.md references/prerequisites.md references/lifecycle.md references/emulator-ui.md; do
  a=$(g rev-parse "$BASE:skills/android-emulator-harness/$f" 2>/dev/null); b=$(g rev-parse "$HEAD:skills/android-emulator-harness/$f" 2>/dev/null)
  if [ -n "$a" ] && [ "$a" = "$b" ]; then ok "harness $f is the same blob at base and head"; else bad "harness $f differs (base: $a, head: $b)"; fi
done
echo

echo "## 2. The harness SKILL.md: additions only"
g diff --numstat "$BASE" "$HEAD" -- "$H"
removed=$(g diff --numstat "$BASE" "$HEAD" -- "$H" | awk '{print $2}')
chk "$removed" 0 "removed lines in the harness SKILL.md"
echo "-- hunk headers (-U0):"
g diff -U0 "$BASE" "$HEAD" -- "$H" | grep '^@@'
n_hunks=$(g diff -U0 "$BASE" "$HEAD" -- "$H" | grep -c '^@@')
chk "$n_hunks" 2 "two hunks"
echo "-- added lines:"
g diff -U0 "$BASE" "$HEAD" -- "$H" | grep '^+' | grep -v '^+++'
echo "-- the hard gate line, at base and at head:"
PAT='FATAL EXCEPTION|ANR in|refcount < 1|UnsatisfiedLink'
gb=$(g show "$BASE:$H" | grep -nF "$PAT"); gh_=$(g show "$HEAD:$H" | grep -nF "$PAT")
echo "base: $gb"; echo "head: $gh_"
if [ -n "$gb" ] && [ "${gb#*:}" = "${gh_#*:}" ]; then ok "the gate line has the same text at base and head (line ${gb%%:*} at base, ${gh_%%:*} at head)"; else bad "the gate line differs or is absent"; fi
echo "-- every base line still present, in order (base is a subsequence of head):"
sub=$(diff <(g show "$BASE:$H") <(g show "$HEAD:$H") | grep -c '^<')
chk "$sub" 0 "base lines missing from head"
echo

echo "## 3. README"
g show "$HEAD:README.md" | grep -n 'android-emulator-triage'
link=$(g show "$HEAD:README.md" | grep -oE '\[`android-emulator-triage`\]\([^)]*\)' | sed -E 's/.*\(([^)]*)\)/\1/')
echo "link target read from the bullet: $link"
chk "$link" "$T/SKILL.md" "the bullet links to $T/SKILL.md"
if g cat-file -e "$HEAD:$link" 2>/dev/null; then ok "$link exists at head ($(g rev-parse "$HEAD:$link"))"; else bad "$link does not exist at head"; fi
la=$(g show "$HEAD:README.md" | grep -n '^#### Android' | cut -d: -f1)
li=$(g show "$HEAD:README.md" | grep -n '^#### iOS' | cut -d: -f1)
lb=$(g show "$HEAD:README.md" | grep -n '^- \*\*\[`android-emulator-triage`\]' | cut -d: -f1)
lw=$(g show "$HEAD:README.md" | grep -n "^## What's in here" | cut -d: -f1)
echo "line of \"## What's in here\": $lw; \"#### Android\": $la; the bullet: $lb; \"#### iOS\": $li"
if [ -n "$lw" ] && [ -n "$la" ] && [ -n "$lb" ] && [ -n "$li" ] && [ "$lw" -lt "$la" ] && [ "$la" -lt "$lb" ] && [ "$lb" -lt "$li" ]; then ok "the bullet sits under What's in here, after #### Android and before #### iOS"; else bad "the bullet is not between #### Android and #### iOS"; fi
between=$(g show "$HEAD:README.md" | sed -n "$((la+1)),$((lb-1))p" | grep -c '^#')
chk "$between" 0 "no other heading between #### Android and the bullet"
name=$(g show "$HEAD:$T/SKILL.md" | awk '/^---$/{n++; next} n==1 && /^name:/{print $2}')
chk "$name" "android-emulator-triage" "front matter name equals the directory name"
for c in "$BASE" "$HEAD"; do
  badge=$(g show "$c:README.md" | grep -oE 'badge/skills-[0-9]+' | head -1 | grep -oE '[0-9]+$')
  dirs=$(g ls-tree -d --name-only "$c" skills/ | wc -l)
  chk "$badge" "$dirs" "skills badge equals the count of directories under skills/ at ${c:0:7}"
done
echo "-- README lines removed and added:"
g diff -U0 "$BASE" "$HEAD" -- README.md | grep -E '^[-+]' | grep -vE '^(\+\+\+|---)' | cut -c1-150
echo

echo "## 4. Both directions, by skill name"
echo "-- harness SKILL.md at head, lines naming android-emulator-triage:"
g show "$HEAD:$H" | grep -n 'android-emulator-triage'
n=$(g show "$HEAD:$H" | grep -c 'android-emulator-triage'); nb=$(g show "$BASE:$H" | grep -c 'android-emulator-triage')
chk "$n" 2 "harness lines naming android-emulator-triage at head (at base: $nb)"
echo "-- each new file, lines naming android-emulator-harness:"
for f in $FILES; do
  n=$(g show "$HEAD:$T/$f" | grep -c 'android-emulator-harness')
  first=$(g show "$HEAD:$T/$f" | grep -n 'android-emulator-harness' | head -1 | cut -c1-110)
  if [ "$n" -ge 1 ]; then ok "$f names android-emulator-harness on $n lines; first: $first"; else bad "$f never names android-emulator-harness"; fi
done
echo

echo "## 5 to 8. Skill names, reference pointers, quoted section titles, link lines"
set +e
python3 -I - "$CO" "$HEAD" "$T" $FILES <<'PY'
import re, subprocess, sys
co, head, T, files = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:]
def show(path):
    r = subprocess.run(["git", "-C", co, "show", f"{head}:{path}"], capture_output=True)
    return r.stdout.decode() if r.returncode == 0 else None
def exists(path):
    return subprocess.run(["git", "-C", co, "cat-file", "-e", f"{head}:{path}"], capture_output=True).returncode == 0
skills = subprocess.run(["git", "-C", co, "ls-tree", "-d", "--name-only", head, "skills/"], capture_output=True).stdout.decode().split()
skills = [s.split("/", 1)[1] for s in skills]
P = F = 0
def ok(m):
    global P; P += 1; print("PASS  " + m)
def bad(m):
    global F; F += 1; print("FAIL  " + m)

def body_units(text):
    """Split a file (front matter and fenced blocks removed) into units: a table row, a list item
    with its wrapped lines, or a paragraph. Each unit keeps the line number it starts on."""
    lines = text.split("\n"); out = []; cur = None; fm = 0; fence = False
    for i, l in enumerate(lines, 1):
        if l.strip() == "---" and fm < 2 and (i == 1 or fm == 1):
            fm += 1; cur = None; continue
        if fm == 1: continue
        if l.startswith("```"):
            fence = not fence; cur = None; continue
        if fence: continue
        if not l.strip():
            cur = None; continue
        if l.startswith("|") or l.startswith("#") or re.match(r"\s*([-*]|\d+\.) ", l):
            cur = [i, l]; out.append(cur)
            if l.startswith("|") or l.startswith("#"): cur = None
            continue
        if cur is None:
            cur = [i, l]; out.append(cur)
        else:
            cur[1] += " " + l.strip()
    return out

print("### 5. Bold skill names")
print("rule: every **word** made of lower-case letters, digits, and at least one hyphen is read as a skill name; other bold text is listed and skipped.")
for f in files:
    text = show(f"{T}/{f}")
    names = re.findall(r"\*\*([^*\n]+)\*\*", text)
    kebab = sorted({n for n in names if re.fullmatch(r"[a-z][a-z0-9]*(-[a-z0-9]+)+", n)})
    other = sorted({n for n in names if n not in kebab})
    for n in kebab:
        cnt = names.count(n)
        if exists(f"skills/{n}/SKILL.md"): ok(f"{f}: **{n}** ({cnt} times) -> skills/{n}/SKILL.md exists")
        else: bad(f"{f}: **{n}** ({cnt} times) -> no skills/{n}/SKILL.md at head")
    print(f"      {f}: bold text not read as a skill name ({len(other)}): " + "; ".join(o[:40] for o in other))
print()

print("### 6. references/<file>.md pointers")
print("rule: a pointer's owner is the nearest owner word before it in the same sentence of the same unit")
print("      (a unit is one table row, one list item with its wrapped lines, or one paragraph; sentences split at")
print("      a full stop or colon followed by a space and a capital letter). An owner word is a bold skill name, or the bare word")
print("      'harness' (read as android-emulator-harness; that reading is an inference and is marked 'inferred').")
print("      With no owner word in the sentence the pointer is read as the triage skill's own file.")
print("      cross-check: among the triage skill and the skills the same unit names (the candidates), the file name must exist under the owner and under no other candidate.")
print("      Skills outside the unit that hold a file of the same name are printed as 'same name elsewhere'; that is information, not a failure.")
allskills = skills
total = 0; rows = []
for f in files:
    for start, unit in body_units(show(f"{T}/{f}")):
        # sentence spans
        cuts = [0] + [m.end() for m in re.finditer(r"[.:][\")]?\s+(?=[A-Z])", unit)] + [len(unit)]
        for m in re.finditer(r"`references/([a-z0-9-]+\.md)`", unit):
            total += 1
            s0 = max(c for c in cuts if c <= m.start())
            sent = unit[s0:m.start()]
            owners = [(x.start(), x.group(1), "named") for x in re.finditer(r"\*\*([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\*\*", sent)]
            owners += [(x.start(), "android-emulator-harness", "inferred") for x in re.finditer(r"(?<![-*a-z])harness(?![-a-z])", sent)]
            if owners:
                _, owner, how = max(owners)
            else:
                owner, how = "android-emulator-triage", "own"
            path = f"skills/{owner}/references/{m.group(1)}"
            cands = {"android-emulator-triage"} | set(re.findall(r"\*\*([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\*\*", unit))
            if re.search(r"(?<![-*a-z])harness(?![-a-z])", unit): cands.add("android-emulator-harness")
            homes = sorted(s for s in cands if exists(f"skills/{s}/references/{m.group(1)}"))
            others = sorted(s for s in allskills if s not in cands and exists(f"skills/{s}/references/{m.group(1)}"))
            tail = unit[m.end():]
            t = re.match(r',? \(?"([^"]+)"', tail)
            title = re.sub(r"\s+", " ", t.group(1)) if t else None
            rows.append((f, start, m.group(1), owner, how, path, homes, title))
            msg = f"{f} (unit at line {start}): references/{m.group(1)} -> {owner} [{how}]; among the unit's candidates the name is under: {', '.join(homes) or 'none'}" + (f"; same name elsewhere: {', '.join(others)}" if others else "")
            if exists(path) and homes == [owner]: ok(msg)
            else: bad(msg)
print(f"      pointers read: {total}; by owner kind: own {sum(r[4]=='own' for r in rows)}, named {sum(r[4]=='named' for r in rows)}, inferred {sum(r[4]=='inferred' for r in rows)}")
raw = sum(len(re.findall(r"references/[a-z0-9-]+\.md", show(f"{T}/{f}").split("\n---\n", 1)[1])) for f in files)
print(f"      raw count of the text references/<name>.md below the front matter in the five files: {raw}")
if raw == total: ok(f"every occurrence was read as a pointer ({total} of {raw})")
else: bad(f"occurrences not read as a pointer: {raw - total} of {raw} (they sit outside back-ticks or inside a fenced block)")
print("-- SKILL.md pointers (the file itself, not a reference):")
for f in files:
    for start, unit in body_units(show(f"{T}/{f}")):
        for m in re.finditer(r"`SKILL\.md`", unit):
            before = unit[:m.start()]
            o = [(x.start(), x.group(1)) for x in re.finditer(r"\*\*([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\*\*", before)]
            o += [(x.start(), "android-emulator-harness") for x in re.finditer(r"(?<![-*a-z])harness(?![-a-z])", before)]
            owner = max(o)[1] if o else "android-emulator-triage"
            if exists(f"skills/{owner}/SKILL.md"): ok(f"{f} (unit at line {start}): SKILL.md -> skills/{owner}/SKILL.md exists")
            else: bad(f"{f} (unit at line {start}): SKILL.md -> skills/{owner}/SKILL.md missing")
print()

print("### 7. Quoted section titles after a pointer")
print("rule: the text in double quotes straight after a pointer, as `references/x.md`, \"Title\" or `references/x.md` (\"Title\"),")
print("      must equal a heading of any level in the target file, or a bold lead (**Title** or **Title.**). White space is collapsed first.")
def headings(path):
    text = show(path); out = []; fence = False
    for i, l in enumerate(text.split("\n"), 1):
        if l.startswith("```"): fence = not fence; continue
        if fence: continue
        m = re.match(r"(#{1,6}) (.+?)\s*$", l)
        if m: out.append((i, m.group(2), l))
        for b in re.findall(r"\*\*([^*]+?)\.?\*\*", l): out.append((i, b, l))
    return out
nt = 0
for f, start, name, owner, how, path, homes, title in rows:
    if not title: continue
    nt += 1
    hs = [h for h in headings(path) if h[1] == title] if exists(path) else []
    if hs: ok(f"{f} (unit at line {start}): \"{title}\" -> {path} line {hs[0][0]}: {hs[0][2][:70]}")
    else: bad(f"{f} (unit at line {start}): \"{title}\" -> no such heading or bold lead in {path}")
print(f"      titles read: {nt} of {len(rows)} pointers (the others carry no quoted title straight after them)")
print("-- quoted titles with no pointer in front (looked up in the file they are written in):")
for f in files:
    text = show(f"{T}/{f}")
    hs = headings(f"{T}/{f}")
    seen = set()
    for start, unit in body_units(text):
        for m in re.finditer(r'(?<!`,) \(?"([A-Z][^"]{2,70})"', unit):
            title = re.sub(r"\s+", " ", m.group(1))
            pre = unit[:m.start()]
            if re.search(r"`references/[a-z0-9-]+\.md`,?$", pre): continue      # already checked above
            hit = [h for h in hs if h[1] == title and h[2].startswith("#")]
            if hit and (f, title) not in seen:
                seen.add((f, title)); ok(f"{f} (unit at line {start}): \"{title}\" -> its own heading at line {hit[0][0]}")
            elif not hit and f.endswith("runtime-failures.md") and unit.startswith("|") and (f, title) not in seen:
                seen.add((f, title)); bad(f"{f} (table row at line {start}): \"{title}\" is no heading of this file")
print("      (a quoted string that is not a heading of its own file is treated as a quotation, not a pointer, except in a table row of runtime-failures.md, whose third column lists sections)")
print()

print("### 8. Lines for links in a pull request body (at head)")
want = [("SKILL.md", "## Route by symptom"), ("SKILL.md", "| Layer | Symptom | The evidence | Next check |"),
        ("references/logging.md", "## Scope logcat to the reproduction"), ("references/logging.md", "## Read the window"),
        ("references/logging.md", "## The example: a runtime crash, or a failed selector?"),
        ("references/build-failures.md", "## From the documentation, not walked"),
        ("references/automation-failures.md", "## 1. Rule out a crash first"),
        ("references/runtime-failures.md", "## Classify with four reads")]
for f, line in want:
    ls = [i for i, l in enumerate(show(f"{T}/{f}").split("\n"), 1) if l.rstrip() == line]
    if len(ls) == 1: ok(f"{T}/{f}#L{ls[0]}  {line}")
    else: bad(f"{T}/{f}: the line '{line}' was found {len(ls)} times")
print(f"\npython part: {P} pass, {F} fail")
sys.exit(1 if F else 0)
PY
pyrc=$?
set -e 2>/dev/null; set +e
echo

echo "## 9. Dashes on added lines"
added=$(g diff -U0 "$BASE" "$HEAD" | grep '^+' | grep -v '^+++')
n_add=$(printf '%s\n' "$added" | wc -l)
em=$(printf '%s\n' "$added" | grep -c $'\xe2\x80\x94')
en=$(printf '%s\n' "$added" | grep -c $'\xe2\x80\x93')
echo "added lines: $n_add; lines with an em dash (U+2014): $em; lines with an en dash (U+2013): $en"
chk "$em" 0 "em dashes on added lines"
chk "$en" 0 "en dashes on added lines"
ctl=$(printf 'a \xe2\x80\x94 b\n' | grep -c $'\xe2\x80\x94')
chk "$ctl" 1 "control: the same count over a line that holds an em dash"
echo

echo "## 10. URLs in the five new files"
urls=$(for f in $FILES; do g show "$HEAD:$T/$f" | grep -oE 'https?://[^ )"`>]+'; done | sort -u)
echo "distinct URLs: $(printf '%s\n' "$urls" | wc -l)"
printf '%s\n' "$urls" | sed 's/^/  /'
echo "-- distinct hosts, with the count of distinct URLs on each:"
printf '%s\n' "$urls" | sed -E 's#https?://([^/]+).*#\1#' | sort | uniq -c
echo "-- URLs outside the sources: front matter (in the body text):"
nb=0; for f in $FILES; do c=$(g show "$HEAD:$T/$f" | awk '/^---$/{n++; next} n>=2' | grep -cE 'https?://'); nb=$((nb+c)); done
echo "body lines with a URL: $nb"
allow='^(developer\.android\.com|source\.android\.com|docs\.gradle\.org|docs\.expo\.dev|reactnative\.dev|docs\.maestro\.dev)$'
off=$(printf '%s\n' "$urls" | sed -E 's#https?://([^/]+).*#\1#' | sort -u | grep -cvE "$allow")
chk "$off" 0 "hosts other than the makers' own documentation sites (Android, Gradle, Expo, React Native, Maestro)"
echo

[ "$pyrc" -eq 0 ] || echo "(the python part reported at least one FAIL; its own tally is above)"
echo "shell part: $pass pass, $fail fail"
