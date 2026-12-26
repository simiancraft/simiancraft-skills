#!/usr/bin/env python3
"""Preservation map for the extraction: where each required item of the old harness
SKILL.md lives at the head, and which removed sentences have no counterpart.

Usage: python3 text-map.py <checkout> [base-ref] [head-sha]
Reads every file with `git show <rev>:<path>`; nothing in the working tree is read.
"""
import re
import subprocess
import sys

CHECKOUT = sys.argv[1]
BASE = sys.argv[2] if len(sys.argv) > 2 else "origin/main"
HEAD = sys.argv[3] if len(sys.argv) > 3 else "84abde67eadba626c6817cf08b46969e18e8dae8"
HS = "skills/android-emulator-harness"
CORE, DRV, CAP = f"{HS}/SKILL.md", f"{HS}/references/driving.md", f"{HS}/references/capture.md"
MOB = "skills/mobile-accessibility/SKILL.md"


def git(*a):
    return subprocess.run(["git", "-C", CHECKOUT, *a], capture_output=True, text=True).stdout


def lines(rev, path):
    return git("show", f"{rev}:{path}").splitlines()


OLD = lines(BASE, CORE)
NEW = {p: lines(HEAD, p) for p in (CORE, DRV, CAP, MOB)}


def show(tag, path, ls, rx, limit=4):
    hits = [(i + 1, l) for i, l in enumerate(ls) if re.search(rx, l)]
    if not hits:
        print(f"    {tag} NOT FOUND  /{rx}/ in {path}")
        return 0
    for n, l in hits[:limit]:
        print(f"    {tag} {path}:{n}: {l.strip()[:210]}")
    if len(hits) > limit:
        print(f"    {tag} ... and {len(hits) - limit} more line(s) matching /{rx}/")
    return len(hits)


print(f"base: {BASE} = {git('rev-parse', BASE).strip()}")
print(f"head: {HEAD}")
print(f"merge base: {git('merge-base', BASE, HEAD).strip()}")
print()
print("== 1. Each item the issue requires preserved: old line(s), then the head line(s) that carry it ==")
# (item, regex on old core SKILL.md, [(head path, regex)])
ITEMS = [
    ("external secrets", r"out-of-repo secrets|keep creds outside|--env KEY=VALUE", [
        (DRV, r"\*\*outside the repo\*\*|never written into a flow file|-e LOGIN_EMAIL=|test-credentials\.env"),
        (CORE, r"secrets kept outside the repo")]),
    ("hierarchy discovery", r"MAESTRO hierarchy|Finding selectors", [
        (DRV, r"^## Find what to target|\"\$MAESTRO\" hierarchy > |Read this before writing a flow"),
        (CORE, r"read the hierarchy|maestro hierarchy")]),
    ("testID-first selectors", r"Selector best practice|prefer `testID`|by testID, stable", [
        (DRV, r"^1\. \*\*`id`\*\*: the handle|address elements by identity|by id; a React Native testID"),
        (MOB, r"Prefer `testID`|same `testID` is what")]),
    ("text selectors", r"Visible-text taps|by visible label", [
        (DRV, r"^2\. \*\*Text\*\*: the name|by text; waits and retries|brittle")]),
    ("waits", r"waits for elements|waits, retries", [
        (DRV, r"^## Waits and assertions|A flow needs no sleeps|\*\*`extendedWaitUntil`\*\* takes|and \*\*`tapOn`\*\* each wait and retry before")]),
    ("assertions", r"assertVisible", [
        (DRV, r"^- \*\*`assertVisible`\*\*, \*\*`assertNotVisible`\*\*|End every flow on an assertion|- assertVisible:")]),
    ("coordinate exceptions, only inside verified bounds, after the semantic action failed",
     r"Driving a slider|widget's own bounds|Last-resort fallback|use only when `hierarchy` shows nothing tappable|re-fetch y after any", [
        (DRV, r"^## Coordinates: only inside verified bounds|\*\*The semantic action failed first\.\*\*|\*\*The point comes from bounds read in this run\*\*|^### A slider|^### A surface the hierarchy cannot see into|Last resort, when the hierarchy shows nothing tappable|read them$|again after any scroll"),
        (MOB, r"rule for when a coordinate is")]),
    ("the logcat hard gate", r"HARD \(gate the run\), logcat|logcat -d \| grep|Also assert expected init lines", [
        (CAP, r"^## The hard gate: logcat|^GATE=|logcat -c  |logcat -d > logcat\.txt|grep -iE \"\$GATE\" logcat\.txt|\*\*Assert the expected lines too\.\*\*"),
        (CORE, r"the logcat hard gate")]),
    ("adb exec-out screencap -p", r"exec-out screencap -p", [
        (CAP, r"exec-out screencap -p > screen\.png")]),
    ("visual review", r"SOFT \(agent eyeballs\)|Don't pixel-diff", [
        (CAP, r"^## The read gate: a screenshot|\*\*open the PNG and read it\*\*|Do not pixel-diff"),
        (CORE, r"a screenshot you read")]),
    ("per-check bundle", r"per-check artifact bundle", [
        (CAP, r"^## One bundle per check|Keep one folder per check|verdict\.txt`: pass or fail"),
        (CORE, r"one bundle per check")]),
    ("Expo Go and development builds paragraph kept in the core (main renamed the Expo Go caveat)", r"\*\*Expo Go and development builds:\*\*", [
        (CORE, r"\*\*Expo Go and development builds:\*\*|both start the flow from a link instead"),
        (DRV, r"exception to `launchApp`; the caveat is in the core")]),
    ("mask specialization link", r"android-emulator-mask-testing", [
        (CORE, r"android-emulator-mask-testing"),
        (DRV, r"android-emulator-mask-testing"),
        (CAP, r"android-emulator-mask-testing")]),
]
for item, old_rx, heads in ITEMS:
    print(f"\n-- {item}")
    show("old ", f"{BASE}:{CORE}", OLD, old_rx)
    total = 0
    for path, rx in heads:
        total += show("head", path, NEW[path], rx)
    print(f"    => {'CARRIED' if total else 'NO HEAD LINE FOUND'} ({total} head line(s) matched)")

print("\n-- Expo Go and development builds, byte comparison of the paragraph (old against head)")
def para(ls):
    i = next(n for n, l in enumerate(ls) if l.startswith("**Expo Go and development builds:**"))
    j = i
    while j < len(ls) and ls[j].strip():
        j += 1
    return ls[i:j]
print("    identical:", para(OLD) == para(NEW[CORE]), f"({len(para(OLD))} lines)")

print("\n== 2. Project-agnostic examples and prior-art citations in the two new files ==")
for p in (DRV, CAP):
    ids = sorted(set(re.findall(r"\bcom\.[a-z0-9_.]+[a-z0-9]", "\n".join(NEW[p]))))
    print(f"-- {p}: package and resource namespaces named: {ids}")
    fm, n = [], 0
    for l in NEW[p]:
        if l.strip() == "---":
            n += 1
            if n == 2:
                break
            continue
        if l.lstrip().startswith("- "):
            fm.append(l.strip()[2:])
    hosts = sorted(set(re.findall(r"https?://([^/\s]+)", "\n".join(fm))))
    print(f"   sources entries: {len(fm)}; URL hosts: {hosts}; non-URL entries: {sum(1 for s in fm if not s.startswith('http'))}")
    for s in fm:
        if not s.startswith("http"):
            print("     non-URL source:", s[:150])
    for rx in (r"prior[- ]art", r"github\.com", r"\bskill\b.{0,30}\b(source|cite)", r"Dark Office", r"refcount"):
        hits = [(i + 1, l) for i, l in enumerate(NEW[p]) if re.search(rx, l, re.I)]
        print(f"   /{rx}/ in file: {len(hits)} line(s)" + "".join(f"\n     {p}:{a}: {b.strip()[:160]}" for a, b in hits))

print("\n== 3. Removed text: every sentence deleted from the core SKILL.md, with its closest head line ==")
print("   Method: take the '-' lines of `git diff base...head` for the core SKILL.md, join them per hunk,")
print("   split on sentence ends, and score each against every line-window of the head files by shared")
print("   word tokens (a rough similarity, printed so the low scores can be read; it is not a judgement).")
diff = git("diff", "-U0", f"{BASE}...{HEAD}", "--", CORE).splitlines()
hunks, cur = [], []
for l in diff:
    if l.startswith("@@"):
        if cur:
            hunks.append(cur)
        cur = []
    elif l.startswith("-") and not l.startswith("---"):
        cur.append(l[1:])
if cur:
    hunks.append(cur)
tok = lambda s: set(re.findall(r"[a-z0-9_<>|.]{3,}", s.lower()))
windows = []
for p, ls in NEW.items():
    for i in range(len(ls)):
        w = " ".join(ls[i:i + 3])
        windows.append((p, i + 1, w, tok(w)))
rows = []
for h in hunks:
    text = " ".join(x.strip() for x in h if x.strip() and not x.strip().startswith("```"))
    for s in re.split(r"(?<=[.:;])\s+(?=[A-Z*`\-\d(])", text):
        s = s.strip()
        t = tok(s)
        if len(t) < 3:
            continue
        best = max(windows, key=lambda w: len(t & w[3]) / len(t))
        rows.append((len(t & best[3]) / len(t), s, best))
rows.sort(key=lambda r: r[0])
for score, s, (p, n, w, _) in rows:
    print(f"  {score:4.2f}  REMOVED: {s[:230]}")
    print(f"        closest head text {p}:{n}: {w.strip()[:170]}")

print("\n== 4. Named phrases of the removed text: present anywhere at the head? ==")
PHRASES = [r"refcount < 1", r"refcount", r"env file", r"Detox", r"Appium", r"RN sliders back onto",
           r"interactive picker", r"auto-targets", r"get\.maestro\.mobile\.dev", r"Dark Office",
           r"preview-toggle", r"app-agnostic", r"final bundled binary", r"SOFT \(agent eyeballs\)",
           r"immediately precedes", r"scroll the parent", r"earlier selections survived", r"\(preferred\)"]
for ph in PHRASES:
    old_n = sum(1 for l in OLD if re.search(ph, l))
    out = git("grep", "-n", "-E", ph, HEAD, "--", "skills", "agents", "README.md")
    hits = [l.split(":", 1)[1] for l in out.splitlines()]
    print(f"  /{ph}/  old core lines: {old_n}; head hits in skills/, agents/, README.md: {len(hits)}")
    for h in hits[:4]:
        print("      ", h[:200])

print("\n== 5. Gate patterns at the head ==")
for p, rx in ((CAP, r"^GATE="), ("skills/android-emulator-mask-testing/SKILL.md", r"logcat gate|UnsatisfiedLink`, `GL_INVALID_ENUM"),
              ("agents/android-emulator-tester.md", r"FATAL EXCEPTION|UnsatisfiedLink|logcat gate")):
    show("head", p, lines(HEAD, p), rx, limit=6)
print("  old core gate line:")
show("old ", f"{BASE}:{CORE}", OLD, r"logcat -d \| grep")

print("\n== 6. Files changed, base...head ==")
print(git("diff", "--stat", f"{BASE}...{HEAD}"))
names = git("diff", "--name-only", f"{BASE}...{HEAD}").split()
for prefix in ("skills/ios-", "skills/expo-ios-simulator", "skills/android-emulator-mask-testing", "agents/", "README.md",
               "skills/expo-developer-tools", "skills/android-accessibility-audit"):
    n = [x for x in names if x.startswith(prefix)]
    print(f"  changed under {prefix}: {len(n)} {n if n else ''}")
