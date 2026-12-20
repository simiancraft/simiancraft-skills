#!/usr/bin/env python3
"""Map the text that left skills/android-emulator-harness/SKILL.md to where it sits in
references/apk.md, and check the structure the change claims.

Usage (inside a clone of the repository):
    python3 00271-2026-12-20-text-map-04.py <base-commit> <head-commit> [<reviewed-commit> [<previous-commit>]]

<reviewed-commit> is the commit the last review read; when it is given, part 11 measures the
revision from it to the head and part 12 follows the review's four points through the text.

Reads the commits with `git show`, `git diff`, and `git merge-tree`; writes nothing.
Phrase checks show presence only: that a string is on a line, not that the sentence is right.

This is the second version of 00271-2026-12-20-text-map.py. The base moved the harness's
variable block out of SKILL.md into references/prerequisites.md, so part 9 follows the
"environment block" pointer there, and part 11 replaces the sibling-branch merge check.

Third version: part 6 names the two Android system components the revised text quotes; part 9
also resolves the section names the text points at in quotes; part 11 is now the revision's
extent (the head is one commit on the reviewed commit); part 12 is new.

Fourth version: the head is now two commits on the reviewed commit. Part 11 lists the commits
between them instead of expecting one; part 12 follows the review's four points with the
phrases as they stand at the head; part 13 is new and measures the second revision alone, from
<previous-commit> (the first revision) to the head: its extent, its bash blocks, and the
phrases it removed and added.
"""
import hashlib
import re
import subprocess
import sys

BASE, HEAD = sys.argv[1], sys.argv[2]
EARLIER = sys.argv[3] if len(sys.argv) > 3 else None
PREVIOUS = sys.argv[4] if len(sys.argv) > 4 else None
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
SYSTEM = {"com.google.android.permissioncontroller", "com.android.permissioncontroller.permission.ui.GrantPermissionsActivity"}
apps = [t for t in tokens if t not in SYSTEM]
check(bool(apps) and all(t.startswith("com.example.app") for t in apps), "the only app package named is the placeholder com.example.app")
print(f"    the other tokens are the Android permission dialog's component, quoted on apk.md line {where(apk, 'com.google.android.permissioncontroller/')}: {sorted(SYSTEM & set(tokens))}")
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
for name in sorted(set(re.findall(r'\("([A-Z][^"]+)"\)|at "([A-Z][^"]+)"', body))):
    name = name[0] or name[1]
    target = [i for i, l in heads if l.lstrip("# ") == name]
    check(bool(target), f'section named in quotes: "{name}" (apk.md lines {where(apk, chr(34) + name + chr(34))}) -> heading on line {target}')
check(bool(where(apk, "(see the hand-off below)")) and [i for i, l in heads if l == "## Hand off at the landing activity"][0] > where(apk, "(see the hand-off below)")[0],
      f"'(see the hand-off below)' on apk.md line {where(apk, '(see the hand-off below)')} precedes the hand-off heading")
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
    REVIEWED = git("rev-parse", EARLIER).stdout.strip()
    old = show(REVIEWED, APK)
    print(f"\n11. the revision: from the reviewed commit {REVIEWED} to the head")
    chain = git("rev-list", "--reverse", "--parents", f"{REVIEWED}..{HEAD}").stdout.split("\n")
    chain = [c.split() for c in chain if c]
    print(f"    commits after the reviewed commit, oldest first (commit, then its parents):")
    for c in chain:
        print("      " + git("log", "-1", "--format=%H %s", c[0]).stdout.strip() + f"   parents: {[x[:12] for x in c[1:]]}")
    linear = all(len(c) == 2 for c in chain) and chain[0][1] == REVIEWED and all(chain[k][1] == chain[k - 1][0] for k in range(1, len(chain))) and chain[-1][0] == git("rev-parse", HEAD).stdout.strip()
    check(linear, f"the head is {len(chain)} single-parent commits on top of the reviewed commit, with no merge between")
    numstat = git("diff", "--numstat", REVIEWED, HEAD).stdout.strip()
    print(f"    git diff --numstat: {numstat}")
    check(git("diff", "--name-only", REVIEWED, HEAD).stdout.split() == [APK], "references/apk.md is the only file the revision touches")
    check(git("rev-parse", f"{REVIEWED}:{SKILL}").stdout == git("rev-parse", f"{HEAD}:{SKILL}").stdout, "SKILL.md is the same git object at the reviewed commit and at the head")
    print(f"    apk.md: {len(old.splitlines())} lines at the reviewed commit, {len(apk.splitlines())} at the head")
    print("    hunks (git diff -U0), old range -> new range:")
    for l in git("diff", "-U0", REVIEWED, HEAD, "--", APK).stdout.splitlines():
        if l.startswith("@@"):
            print(f"      {l.split('@@')[1].strip()}")
    print("    apk.md section by section (SHA-256 of the text, first 16 hex digits; lines at the reviewed commit, lines at the head):")
    o, n = dict(sections(old)), dict(sections(apk))
    for name, _ in sections(apk):
        state = "IDENTICAL" if o.get(name) == n[name] else ("CHANGED" if name in o else "ADDED")
        print(f"      {state:9}  {h(o[name]) if name in o else '-' * 16}  {h(n[name])}  {len(o.get(name, '').splitlines()):3} {len(n[name].splitlines()):3}  {name}")
    check([name for name, _ in sections(old)] == [name for name, _ in sections(apk)], "the same headings in the same order at both commits")
    def blocks(text):
        out, cur = [], None
        for l in text.splitlines():
            if re.match(r" *```bash$", l):
                cur = []
            elif re.match(r" *```$", l) and cur is not None:
                out.append("\n".join(cur)); cur = None
            elif cur is not None:
                cur.append(l)
        return out
    ob, nb = blocks(old), blocks(apk)
    print(f"    fenced bash blocks: {len(ob)} at the reviewed commit, {len(nb)} at the head")
    for k, (a, c) in enumerate(zip(ob, nb), 1):
        print(f"      block {k:2}: {'identical' if a == c else 'CHANGED'}")
        if a != c:
            for l in a.splitlines():
                if l not in c.splitlines():
                    print(f"          - {l.strip()}")
            for l in c.splitlines():
                if l not in a.splitlines():
                    print(f"          + {l.strip()}")
    check(len(ob) == len(nb) == 10, "ten fenced bash blocks at both commits")

    print("\n12. the review's four points, phrase by phrase (lines at the reviewed commit -> lines at the head)")
    def row(phrase, gone=None, here=None):
        a, c = where(old, phrase), where(apk, phrase)
        print(f"    {a} -> {c}  `{phrase}`")
        if gone:
            check(bool(a) and not c, f"removed: `{phrase}`")
        if here:
            check(not a and bool(c), f"new at the head: `{phrase}`")
    print("  point 1, permissions:")
    row("fails with a `SecurityException`", gone=True)
    row("A clean exit does", here=True)
    row("On API 36 the same", here=True)
    row('grep "android.permission.CAMERA: granted="', here=True)
    row("Only `granted=true` on that permission's own line is a grant", here=True)
    row("is not one. A declared runtime permission that is not granted reads", here=True)
    row("**A read made straight after the install.**", here=True)
    row("**`POST_NOTIFICATIONS` on API 30.**", here=True)
    row("So gate on finding `granted=true` for the permission you need.", here=True)
    row("which permissions get a line varies by image")
    check(not where(apk, "which permissions get a line varies by image"), "not in apk.md at the head: `which permissions get a line varies by image`")
    row("`eas build:run` installed.", gone=True)
    row("granted no runtime permission to the sample walked", here=True)
    print("  point 2, install:")
    row("INSTALL_FAILED_<REASON>", gone=True)
    row("Failure [<CODE>]", here=True)
    row("The install's own result is the confirmation", here=True)
    row("`pm path` counts only after a `Success`", here=True)
    row("The codes come in more than one family", here=True)
    row("INSTALL_FAILED_NO_MATCHING_ABIS")
    row("INSTALL_FAILED_VERSION_DOWNGRADE", here=True)
    row("INSTALL_PARSE_FAILED_NO_CERTIFICATES", here=True)
    print("  point 3, launch and hand-off:")
    row("Success ends with `Events injected: 1`", gone=True)
    row("that is the Monkey's result, not the app's", here=True)
    row("before the app finishes starting", gone=True)
    row("It does not say the app", here=True)
    row("GrantPermissionsActivity", here=True)
    row("Rule this", here=True)
    row("That is what is visible now", here=True)
    print("  point 4, sources and the EAS text:")
    for phrase in ("emulator.js", "download.js", "Build downloaded to", "adb install -r -d", "first running emulator", "starts its launcher activity", "which AVD"):
        row(phrase)
        check(not where(apk, phrase), f"not in apk.md at the head: `{phrase}`")
    row("no eas command was run against an account", here=True)
    row("The help does not say where the file is written", here=True)
    row("There is no `--non-interactive` flag", here=True)
    row("./gradlew assembleRelease and installDebug output on one sample project", here=True)
    for word in ("source code", "implementation", "eas-cli/build", ".js"):
        check(not any(word in l for l in apk.splitlines()), f"no line of apk.md at the head contains '{word}'")
    print("  the sources list at the head:")
    for k, e in enumerate(entries, 1):
        print(f"    {k:2}  {e[:150]}")
    old_entries = re.findall(r"^  - (.*)$", old.split("---\n")[1], flags=re.M)
    print(f"  entries only at the reviewed commit: {[e[:90] for e in old_entries if e not in entries]}")
    print(f"  entries only at the head:            {[e[:90] for e in entries if e not in old_entries]}")

if EARLIER and PREVIOUS:
    PREV = git("rev-parse", PREVIOUS).stdout.strip()
    HEADSHA = git("rev-parse", HEAD).stdout.strip()
    prev = show(PREV, APK)
    print(f"\n13. the second revision alone: from {PREV} to the head")
    parents = git("rev-list", "--parents", "-n", "1", HEAD).stdout.split()[1:]
    print(f"    parents of the head: {parents}")
    check(parents == [PREV], "the head is one commit on top of it")
    print("    " + git("log", "-1", "--format=%H %s", HEAD).stdout.strip())
    print(f"    git diff --numstat: {git('diff', '--numstat', PREV, HEAD).stdout.strip()}")
    check(git("diff", "--name-only", PREV, HEAD).stdout.split() == [APK], "references/apk.md is the only file it touches")
    check(git("rev-parse", f"{PREV}:{SKILL}").stdout == git("rev-parse", f"{HEAD}:{SKILL}").stdout, "SKILL.md is the same git object at both commits")
    print(f"    apk.md: {len(prev.splitlines())} lines before, {len(apk.splitlines())} at the head")
    print("    hunks (git diff -U0), old range -> new range:")
    for l in git("diff", "-U0", PREV, HEAD, "--", APK).stdout.splitlines():
        if l.startswith("@@"):
            print(f"      {l.split('@@')[1].strip()}")
    print("    apk.md section by section (SHA-256 of the text, first 16 hex digits; lines before, lines at the head):")
    o, n = dict(sections(prev)), dict(sections(apk))
    for name, _ in sections(apk):
        state = "IDENTICAL" if o.get(name) == n[name] else ("CHANGED" if name in o else "ADDED")
        print(f"      {state:9}  {h(o[name]) if name in o else '-' * 16}  {h(n[name])}  {len(o.get(name, '').splitlines()):3} {len(n[name].splitlines()):3}  {name}")
    pb, nb = blocks(prev), blocks(apk)
    print(f"    fenced bash blocks: {len(pb)} before, {len(nb)} at the head")
    for k, (a, c) in enumerate(zip(pb, nb), 1):
        print(f"      block {k:2}: {'identical' if a == c else 'CHANGED'}  {h(a)}  {h(c)}")
    check(len(pb) == len(nb) == 10 and pb == nb, "ten fenced bash blocks, each byte-identical at both commits")
    added2 = [l[1:] for l in git("diff", "-U0", PREV, HEAD).stdout.splitlines() if l.startswith("+") and not l.startswith("+++")]
    check(not any("\u2014" in l or "\u2013" in l for l in added2), f"no em dash or en dash on the {len(added2)} lines it adds")
    def row2(phrase, gone=False, here=False):
        a, c = where(prev, phrase), where(apk, phrase)
        print(f"    {a} -> {c}  `{phrase}`")
        if gone:
            check(bool(a) and not c, f"removed by the second revision: `{phrase}`")
        if here:
            check(not a and bool(c), f"added by the second revision: `{phrase}`")
    print("  the permission read-back ('What is granted now'):")
    row2("which permissions get a line varies by image", gone=True)
    row2("API 30 and API 36 listed none of them", gone=True)
    row2("there a permission's line appeared once", gone=True)
    row2("So do not count lines or grep for", gone=True)
    row2("Only `granted=true` on that permission's own line is a grant")
    row2("is not one. A declared runtime permission that is not granted reads", here=True)
    row2("it back, on all three images. A declared permission had no line at all in two cases:", here=True)
    row2("**A read made straight after the install.**", here=True)
    row2("above, run as the next command, found no line on API 30 and API 36 (exit 1)", here=True)
    row2("about a quarter of a second of the install returning", here=True)
    row2("listing them. API 34 listed them on the first read.", here=True)
    row2("install is a reason to read again, not a finding.", here=True)
    row2("**`POST_NOTIFICATIONS` on API 30.**", here=True)
    row2("any point there, even after `-g`; API 34 and API 36 listed it with the others.", here=True)
    row2("So gate on finding `granted=true` for the permission you need.", here=True)
    row2("when it finds no `granted=false` also passes on a missing line", here=True)
    row2("lines differs by image, so do not count them.", here=True)
    print("  the source commit ('Know which build you have'):")
    row2("eas build:view", gone=True)
    row2("and compare its git commit", gone=True)
    row2("`eas build:list -p android --git-commit-hash <sha> --json --non-interactive` returns", here=True)
    row2("only builds created with that git commit hash, so a build it returns was made from", here=True)
    row2("`--limit` defaults to 10 and is capped at 50", here=True)
    row2("`--offset` moves the start", here=True)
    row2("Pass the full hash; the help does not say whether a short one matches.", here=True)
    print("  the GrantPermissionsActivity case:")
    row2("force-stop alone left the dialog in front on every image walked", here=True)
    row2("app only after the launch that followed the grant.", here=True)
    row2("launch again; or, when the prompt is itself under test, drive the dialog.")
    print("  the sources list:")
    prev_entries = re.findall(r"^  - (.*)$", prev.split("---\n")[1], flags=re.M)
    print(f"    entries only before:      {[e[:110] for e in prev_entries if e not in entries]}")
    print(f"    entries only at the head: {[e[:110] for e in entries if e not in prev_entries]}")
    check(len(prev_entries) == len(entries), f"the same number of entries ({len(entries)}) at both commits")

print(f"\n{'ALL CHECKS PASS' if not FAILS else str(len(FAILS)) + ' CHECK(S) FAILED'}")
sys.exit(1 if FAILS else 0)
