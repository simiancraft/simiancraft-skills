#!/usr/bin/env python3
"""Map the text that left skills/android-emulator-harness/SKILL.md to where it sits in
references/apk.md, and check the structure the change claims.

Usage (inside a clone of the repository):
    python3 00271-2026-12-20-text-map-02.py <base-commit> <head-commit> [<earlier-commit>]

<earlier-commit> is the branch's own commit from before it was merged with the base; when it
is given, part 11 checks that the merge carried the change over untouched.

Reads the commits with `git show`, `git diff`, and `git merge-tree`; writes nothing.
Phrase checks show presence only: that a string is on a line, not that the sentence is right.

This is the second version of 00271-2026-12-20-text-map.py. The base moved the harness's
variable block out of SKILL.md into references/prerequisites.md, so part 9 follows the
"environment block" pointer there, and part 11 replaces the sibling-branch merge check.
"""
import hashlib
import re
import subprocess
import sys

BASE, HEAD = sys.argv[1], sys.argv[2]
EARLIER = sys.argv[3] if len(sys.argv) > 3 else None
SKILL = "skills/android-emulator-harness/SKILL.md"
APK = "skills/android-emulator-harness/references/apk.md"
PRE = "skills/android-emulator-harness/references/prerequisites.md"
LIFE = "skills/android-emulator-harness/references/lifecycle.md"
FAILS = []


def git(*args, check=True):
    r = subprocess.run(["git", *args], capture_output=True, text=True)
    if check and r.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} failed: {r.stderr}")
    return r


def show(commit, path):
    r = git("show", f"{commit}:{path}", check=False)
    return r.stdout if r.returncode == 0 else None


def h(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def where(text, needle):
    return [i for i, line in enumerate(text.splitlines(), 1) if needle in line]


def check(ok, label):
    print(f"  {'ok  ' if ok else 'FAIL'}  {label}")
    if not ok:
        FAILS.append(label)


def sections(text):
    """Split on '## ' headings; the part before the first heading is '(front matter and preamble)'."""
    out, name, buf = [], "(front matter and preamble)", []
    for line in text.splitlines(keepends=True):
        if line.startswith("## "):
            out.append((name, "".join(buf)))
            name, buf = line.strip(), []
        buf.append(line)
    out.append((name, "".join(buf)))
    return out


base_skill, head_skill, apk = show(BASE, SKILL), show(HEAD, SKILL), show(HEAD, APK)
pre = show(HEAD, PRE)

print(f"base {BASE}\nhead {HEAD}\n")
print("1. files that differ between base and head")
print(git("diff", "--name-status", BASE, HEAD).stdout.rstrip())
print(git("diff", "--numstat", BASE, HEAD).stdout.rstrip())
changed = git("diff", "--name-only", BASE, HEAD).stdout.split()
check(sorted(changed) == sorted([SKILL, APK]), "exactly SKILL.md and references/apk.md of android-emulator-harness differ")
for other in (PRE, LIFE, "skills/android-emulator-mask-testing", "skills/ios-simulator", "skills/ios-simulator-flow-evidence",
              "skills/ios-simulator-triage", "skills/expo-ios-simulator", "agents", "README.md"):
    same = git("rev-parse", f"{BASE}:{other}", check=False).stdout == git("rev-parse", f"{HEAD}:{other}", check=False).stdout
    check(same, f"{other}: same git object at base and head")

print("\n2. SKILL.md, section by section (SHA-256 of the text, first 16 hex digits)")
b, hd = dict(sections(base_skill)), dict(sections(head_skill))
for name, _ in sections(base_skill):
    state = "IDENTICAL" if b[name] == hd.get(name) else ("CHANGED" if name in hd else "REMOVED")
    print(f"  {state:9}  {h(b[name])}  {h(hd[name]) if name in hd else '-' * 16}  {name}")
for name, _ in sections(head_skill):
    if name not in b:
        print(f"  ADDED      {'-' * 16}  {h(hd[name])}  {name}")
three = "## 3. Acquire + launch the app"
marker = "**Launch-type fork (check the landing activity):**"
b_open, b_rest = b[three].split(marker)
h_open, h_rest = hd[three].split(marker)
print(f"  inside section 3, split at the line '{marker}':")
print(f"    before it  base {h(b_open)}  head {h(h_open)}  ({len(b_open.splitlines())} lines at base, {len(h_open.splitlines())} at head)")
print(f"    from it on base {h(b_rest)}  head {h(h_rest)}  ({len(b_rest.splitlines())} lines)")
check(b_rest == h_rest, "section 3 from the launch-type fork on (fork, dev menu, auth/login) is byte-identical")
check([n for n in b if b[n] != hd.get(n)] == [three], "section 3 is the only section of SKILL.md that differs")
check(len(where(head_skill, "`references/apk.md`")) == 1 and where(head_skill, "`references/apk.md`")[0] > where(head_skill, three)[0],
      f"section 3 routes to `references/apk.md` (SKILL.md line {where(head_skill, '`references/apk.md`')})")
print("  section 3 before the fork, as it stands at the head:")
for line in h_open.splitlines()[2:]:
    print(f"    | {line}")

print("\n3. the text that left section 3, and where it sits at the head")
print("  the removed opening, as it stood at the base:")
for line in b_open.splitlines()[2:]:
    print(f"    | {line}")
moved = [
    ("gradlew assembleDebug", "local Gradle build"),
    ("assembleDebug|Release", "the Release variant", "assembleRelease"),
    ("eas build:run -p android --latest", "EAS: download and install"),
    ("eas build:download --build-id <id>", "EAS: download only"),
    ("build_list", "the Expo MCP tool"),
    ("eas build:list", "inspect the build list"),
    ("--json", "JSON output"),
    ("stale binary", "the stale-binary warning"),
    ('AAPT2="$(ls "$SDK"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -1)"', "newest aapt2"),
    ("dump badging app.apk", "aapt2 dump badging"),
    ("install -r -g app.apk", "install with grants"),
    ('shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1', "launcher dispatch"),
]
for needle, what, *now in moved:
    at_head = now[0] if now else needle
    check(bool(where(b_open, needle)) and bool(where(apk, at_head)),
          f"{what}: `{needle[:60]}` was in the removed text; "
          + (f"`{at_head}` is on " if now else "") + f"apk.md lines {where(apk, at_head)}")
print("  forms the change dropped on purpose (count at base in SKILL.md section 3, count at head in apk.md):")
for needle, now in [("./android/gradlew", "./gradlew assembleDebug"), ("mcp__expo-mcp__build_list", "`build_list`"),
                    ("sed -n \"s/package: name=", "dump packagename")]:
    print(f"    `{needle}`: {len(where(b_open, needle))} -> {len(where(apk, needle))};  now `{now}` at apk.md lines {where(apk, now)}")

print("\n4. the issue's acceptance list against the headings of apk.md")
heads, fenced = [], False
for i, l in enumerate(apk.splitlines(), 1):
    if l.lstrip().startswith("```"):
        fenced = not fenced
    elif not fenced and l.startswith("#"):
        heads.append((i, l))
for i, l in heads:
    print(f"    {i:4}  {l}")
want = {"local Gradle": "### A local Gradle build", "EAS artifacts": "### An EAS artifact", "build identity": "## Know which build you have",
        "package discovery": "## Find the package", "installation": "## Install", "permission grants": "## Permission grants",
        "launcher dispatch": "## Launch", "hand off at the landing activity": "## Hand off at the landing activity"}
for ask, heading in want.items():
    check(any(l == heading for _, l in heads), f"{ask}: heading '{heading}'")

print("\n5. no Metro instructions in apk.md (case-insensitive line counts)")
for needle in ("metro", "adb reverse", "expo-development-client", "8081", "expo start", "devlauncher", "10.0.2.2"):
    n = sum(1 for line in apk.splitlines() if needle in line.lower())
    check(n == 0, f"'{needle}': {n} lines")
print(f"  the hand-off: apk.md lines {where(apk, 'launch-type fork')} name the launch-type fork; SKILL.md line {where(head_skill, 'Launch-type fork')} holds it")

print("\n6. project-agnostic examples: every package-like and scope-like token in apk.md")
tokens = sorted(set(re.findall(r"\b(?:com|org|io|net)\.[a-z0-9_]+(?:\.[A-Za-z0-9_]+)*", apk)))
print(f"    reverse-DNS tokens: {tokens}")
check(bool(tokens) and all(t.startswith("com.example.app") for t in tokens), "the only package named is the placeholder com.example.app")
print(f"    @scope/ tokens: {sorted(set(re.findall(r'@[a-z0-9-]+/[a-z0-9-]+', apk)))}")

print("\n7. sources: tool output or official documentation, and no prior-art citation")
front = apk.split("---\n")[1]
entries = re.findall(r"^  - (.*)$", front, flags=re.M)
hosts = sorted({re.match(r"https://([^/ ]+)", e).group(1) for e in entries if e.startswith("https://")})
print(f"    {len(entries)} entries: {sum(1 for e in entries if e.startswith('https://'))} URLs, {sum(1 for e in entries if e.startswith(chr(34)))} tool-output descriptions")
print(f"    hosts: {hosts}")
check(set(hosts) <= {"developer.android.com", "docs.expo.dev", "reactnative.dev"}, "every URL host is the documentation site of the tool's maker")
for needle in ("github.com", "stackoverflow", "medium.com", "blog"):
    check(needle not in apk.lower(), f"'{needle}' does not appear in apk.md")
check(not re.search(r"(?<![\w&])#\d{1,5}\b", apk), "no issue or pull request number in apk.md")
body = apk.split("---\n", 2)[2]
check(not re.search(r"https?://", body), "no URL outside the sources list")

print("\n8. the frontmatter convention (keys of every skills/ios-simulator/references/*.md at the head, then apk.md)")
ios = git("ls-tree", "--name-only", f"{HEAD}:skills/ios-simulator/references").stdout.split()
keysets = {name: re.findall(r"^([a-z_]+):", show(HEAD, f"skills/ios-simulator/references/{name}").split("---\n")[1], flags=re.M) for name in ios}
for name, keys in keysets.items():
    print(f"    {name}: {keys}")
apk_keys = re.findall(r"^([a-z_]+):", front, flags=re.M)
print(f"    apk.md: {apk_keys}")
check(all(keys == apk_keys for keys in keysets.values()), "apk.md carries the same keys in the same order")

print("\n9. every reference in the new text resolves at the head")
mask = show(HEAD, "skills/android-emulator-mask-testing/SKILL.md")
check(apk is not None, f"SKILL.md names `references/apk.md`: {APK} exists")
check(head_skill is not None and bool(where(apk, "harness `SKILL.md`")), f"apk.md names the harness `SKILL.md` (lines {where(apk, 'harness `SKILL.md`')}): it exists")
check(mask is not None and bool(where(apk, "**android-emulator-mask-testing**")), f"apk.md names **android-emulator-mask-testing** (line {where(apk, '**android-emulator-mask-testing**')}): its SKILL.md exists")
check(bool(where(apk, "**android-emulator-harness**")), f"apk.md names **android-emulator-harness** (line {where(apk, '**android-emulator-harness**')}): its SKILL.md exists")
pointers = [
    ("launch-type fork", apk, "**Launch-type fork", head_skill, "SKILL.md"),
    ("developer menu", apk, "**The dev menu.**", head_skill, "SKILL.md"),
    ("login", apk, "**Auth/login.**", head_skill, "SKILL.md"),
    ("logcat gate", apk, "**HARD (gate the run), logcat:**", head_skill, "SKILL.md"),
    ("unzip -l app.apk | grep mediapipe", apk, "unzip -l app.apk | grep mediapipe", mask, "android-emulator-mask-testing/SKILL.md"),
    ('"Find the package"', apk, "## Find the package", apk, "apk.md"),
]
for phrase, src, target, dst, dst_name in pointers:
    check(bool(where(src, phrase)) and bool(where(dst, target)),
          f"'{phrase}' (apk.md lines {where(src, phrase)}) -> '{target}' at {dst_name} line {where(dst, target)}")
nxt = [l for i, l in heads if i > where(apk, "(next section)")[0]][0]
check(nxt == "## Permission grants", f"'(next section)' on apk.md line {where(apk, '(next section)')} is followed by the heading '{nxt}'")
print("    the 'environment block' pointer, followed from apk.md:")
env_line = where(apk, "environment block")[0]
print(f"      apk.md lines {env_line} to {env_line + 1}: {' '.join(l.strip() for l in apk.splitlines()[env_line - 2:env_line + 1])}")
print(f"      assignments of ADB= in SKILL.md at the head: lines {where(head_skill, 'ADB=')}")
check(not where(head_skill, "ADB=") and not where(head_skill, "SDK="), "SKILL.md at the head holds no variable block of its own (no SDK= or ADB= assignment)")
before = where(head_skill, "## Before anything")
route = [n for n in where(head_skill, "`references/prerequisites.md`") if before and n > before[0]][:1]
check(bool(before) and bool(route), f"SKILL.md '## Before anything' (line {before}) routes to `references/prerequisites.md` (line {route})")
if route:
    for n in range(route[0], route[0] + 6):
        print(f"      SKILL.md:{n}: {head_skill.splitlines()[n - 1]}")
check(pre is not None and bool(where(pre, "## Resolve the binaries")), f"references/prerequisites.md exists and holds '## Resolve the binaries' (line {where(pre or '', '## Resolve the binaries')})")
pre_fence = [i for i, l in enumerate((pre or "").splitlines(), 1) if l.startswith("```")]
for v in ("$SDK", "$ADB"):
    at = [n for n in where(pre or "", v[1:] + "=") if len(pre_fence) >= 2 and pre_fence[0] < n < pre_fence[1]]
    check(bool(at), f"{v}, which apk.md uses, is assigned inside the first fenced block of references/prerequisites.md (line {at})")
check(not where(apk, "prerequisites.md"), "apk.md itself does not name prerequisites.md; its pointer reaches the block through SKILL.md, not directly")
used = sorted(set(re.findall(r"\$\{?([A-Z][A-Z0-9_]*)", body)))
print(f"    shell variables apk.md uses: {used}; it assigns {sorted(set(re.findall(r'^ *([A-Z][A-Z0-9_]*)=', body, flags=re.M)))} itself")

print("\n10. punctuation of the added lines")
added = [l[1:] for l in git("diff", "-U0", BASE, HEAD).stdout.splitlines() if l.startswith("+") and not l.startswith("+++")]
check(not any("\u2014" in l or "\u2013" in l for l in added), f"no em dash or en dash on the {len(added)} added lines")

if EARLIER:
    print(f"\n11. the head is a merge of the base into the branch's earlier commit {EARLIER}")
    parents = git("rev-list", "--parents", "-n", "1", HEAD).stdout.split()[1:]
    print(f"    parents of the head: {parents}")
    check(sorted(parents) == sorted([git('rev-parse', EARLIER).stdout.strip(), git('rev-parse', BASE).stdout.strip()]), "the head's two parents are the earlier commit and the base")
    r = git("merge-tree", "--write-tree", EARLIER, BASE, check=False)
    tree = r.stdout.split()[0] if r.stdout else ""
    head_tree = git("rev-parse", HEAD + "^{tree}").stdout.strip()
    check(r.returncode == 0 and tree == head_tree, f"git merge-tree --write-tree of the two exits {r.returncode} with tree {tree[:12]}; the head's tree is {head_tree[:12]} (the merge needed no hand edit)")
    check(git("rev-parse", f"{EARLIER}:{APK}").stdout == git("rev-parse", f"{HEAD}:{APK}").stdout, f"references/apk.md is the same git object at the earlier commit and at the head ({git('rev-parse', f'{HEAD}:{APK}').stdout.strip()[:12]})")
    e3 = dict(sections(show(EARLIER, SKILL)))[three]
    check(e3 == hd[three], f"section 3 of SKILL.md is byte-identical at the earlier commit and at the head ({h(e3)})")

print(f"\n{'ALL CHECKS PASS' if not FAILS else str(len(FAILS)) + ' CHECK(S) FAILED'}")
sys.exit(1 if FAILS else 0)
