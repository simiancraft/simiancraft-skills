#!/usr/bin/env python3
"""What the revision changed in the text, read with git only.

usage: python3 -I revision-text.py <checkout> <reviewed commit> <head>

1. Extent: numstat of reviewed..head, and which paths under skills/ differ.
2. Fenced blocks: every fenced block of the five files at both commits, by heading, with a short hash.
3. Phrases: the line numbers of fixed phrases at each commit. A phrase check shows presence, not meaning.
4. Every line of the five files at <head> that carries one of the words the review named.
5. The README badge against the count of skills/*/SKILL.md, and dashes on added lines.
The checkout path prints as <checkout>.
"""
import hashlib, re, subprocess, sys

CO, REV, HEAD = sys.argv[1:4]
T = "skills/android-emulator-triage/"
FILES = ["SKILL.md", "references/logging.md", "references/runtime-failures.md", "references/automation-failures.md", "references/build-failures.md"]


def git(*a):
    return subprocess.run(["git", "-C", CO, *a], capture_output=True, check=True).stdout.decode()


def show(c, p):
    return git("show", f"{c}:{p}")


print(f"revision text; checkout=<checkout> reviewed={REV} head={HEAD}")
print(f"parents of head: {git('rev-list', '--parents', '-n', '1', HEAD).split()[1:]}")
print("\n## 1. Extent")
print(git("diff", "--numstat", REV, HEAD).rstrip())
names = git("diff", "--name-only", REV, HEAD).split()
print(f"files changed: {len(names)}; outside {T} and README.md: {[n for n in names if not n.startswith(T) and n != 'README.md']}")
for p in ["skills/android-emulator-harness", "skills/android-emulator-flow-evidence", "skills/expo-android-emulator", "skills/ios-simulator-triage", ".github", "package.json", "bun.lock", "biome.jsonc"]:
    a, b = git("rev-parse", f"{REV}:{p}").strip(), git("rev-parse", f"{HEAD}:{p}").strip()
    print(f"{'same object' if a == b else 'DIFFERS    '} at both commits: {p} ({b[:12]})")


def blocks(text):
    out, head, cur, lang, n = [], "(top)", None, "", {}
    for line in text.split("\n"):
        if line.startswith("```"):
            if cur is None:
                cur, lang = [], line[3:].strip()
            else:
                n[head] = n.get(head, 0) + 1
                out.append((head, n[head], lang, "\n".join(cur)))
                cur = None
        elif cur is not None:
            cur.append(line)
        elif line.startswith("#"):
            head = line.strip()
    return out


print("\n## 2. Fenced blocks at the reviewed commit and at the head (file, heading, n-th block under it, language, lines, sha256 prefix)")
tot = {"same": 0, "changed": 0, "new": 0}
for f in FILES:
    old = {(h, i): (lang, body) for h, i, lang, body in blocks(show(REV, T + f))}
    for h, i, lang, body in blocks(show(HEAD, T + f)):
        hh = hashlib.sha256(body.encode()).hexdigest()[:10]
        if (h, i) not in old:
            kind = "new"
        elif old[(h, i)][1] == body:
            kind = "same"
        else:
            kind = "changed"
        tot[kind] += 1
        if kind != "same":
            was = "" if kind == "new" else f" (was {len(old[(h, i)][1].splitlines())} lines)"
            print(f"{kind:8} {f} | {h} | block {i} | {lang or '-'} | {len(body.splitlines())} lines{was} | {hh}")
    gone = [k for k in old if k not in {(h, i) for h, i, _, _ in blocks(show(HEAD, T + f))}]
    if gone:
        print(f"REMOVED  {f}: {gone}")
print(f"blocks at the head: {sum(tot.values())}; same as reviewed: {tot['same']}; changed: {tot['changed']}; new: {tot['new']}")

PHRASES = [
    ("point 1", "references/logging.md", '--pid="$PID"'),
    ("point 1", "references/logging.md", 'APP_PID="${PID:-$PID_NOW}"'),
    ("point 1", "references/logging.md", '[ -z "$APP_PID" ] || "$ADB" logcat -d -t "$T0" --pid="$APP_PID"'),
    ("point 1", "references/logging.md", 'PID_NOW="$("$ADB" shell pidof -s "$PKG")"'),
    ("point 1", "references/logging.md", "logcat: pid  out of range."),
    ("point 1", "references/logging.md", '"$ADB" logcat -d -t "$T0" > window.log'),
    ("point 1", "references/logging.md", '"$ADB" logcat -b crash -d -t "$T0" > crash.log'),
    ("point 2", "SKILL.md", "empty: nothing crashed"),
    ("point 2", "SKILL.md", "no crash record in the retained window since T0"),
    ("point 2", "SKILL.md", "An empty crash read does not rule a crash out either"),
    ("point 2", "references/logging.md", "When the crash buffer is empty, the app is alive"),
    ("point 2", "references/logging.md", "### An empty read is not a live app"),
    ("point 2", "references/logging.md", '"$ADB" shell pidof -s com.android.settings'),
    ("point 2", "references/runtime-failures.md", "a JavaScript error the app survived"),
    ("point 2", "references/runtime-failures.md", "the app is alive and said nothing"),
    ("point 2", "references/runtime-failures.md", "no matching record in the retained window"),
    ("point 2", "references/runtime-failures.md", "### Is the app still there?"),
    ("point 2", "references/runtime-failures.md", "the crash buffer does."),
    ("point 2", "references/automation-failures.md", "and you stay in this file"),
    ("point 2", "references/automation-failures.md", "It does not yet mean the app is alive"),
    ("point 2", "references/automation-failures.md", '"$ADB" shell pidof -s com.example.app'),
    ("point 3", "SKILL.md", "above `> Task :app:compileDebugKotlin FAILED`"),
    ("point 3", "SKILL.md", "next to `> Task :app:compileDebugKotlin FAILED`"),
    ("point 3", "references/build-failures.md", "trust the earliest phase with errors"),
    ("point 3", "references/build-failures.md", '"Often, the earliest phase with errors will'),
    ("point 3", "references/build-failures.md", "That is a starting point"),
    ("point 3", "references/build-failures.md", "directly below"),
]
print("\n## 3. Fixed phrases: line numbers at the reviewed commit and at the head ('-' is absent)")
for pt, f, ph in PHRASES:
    def where(c):
        ls = [str(i) for i, l in enumerate(show(c, T + f).split("\n"), 1) if ph in l]
        return ",".join(ls) or "-"
    print(f"{pt} | {f} | reviewed {where(REV):>9} | head {where(HEAD):>9} | {ph}")

print("\n## 4. Lines at the head with 'alive', 'survived', 'nothing crashed', or 'is not there' said of a crash")
for f in FILES:
    for i, l in enumerate(show(HEAD, T + f).split("\n"), 1):
        if re.search(r"\balive\b|\bsurviv|nothing crashed", l):
            print(f"{f}:{i}: {l.strip()[:190]}")

print("\n## 5. The badge, and dashes")
for c in (REV, HEAD):
    badge = re.search(r"badge/skills-(\d+)-", show(c, "README.md")).group(1)
    n = sum(1 for l in git("ls-tree", "-r", "--name-only", c, "skills/").split() if re.fullmatch(r"skills/[^/]+/SKILL\.md", l))
    print(f"{c[:7]}: badge skills-{badge}; skills/*/SKILL.md files: {n}; {'equal' if int(badge) == n else 'NOT EQUAL'}")
added = [l[1:] for l in git("diff", "-U0", REV, HEAD).split("\n") if l.startswith("+") and not l.startswith("+++")]
print(f"added lines: {len(added)}; with an em dash or an en dash: {sum(1 for l in added if chr(0x2014) in l or chr(0x2013) in l)}")
