#!/usr/bin/env python3
"""catch-up-check.py <proved head> <caught-up head> <merged base>     (from any clone holding all three)

What a merge of the base brought under the proof of pull request 315, read with git alone; nothing
is checked out or written. It prints:
  1. the parents of the caught-up head, and the files that differ between the two heads;
  2. for each file the pull request changes, its blob at both heads;
  3. the relative-import closure of the change's three TypeScript files at the caught-up head, and
     which files of that closure differ between the two heads;
  4. which differing files import a file of the change (reverse consumers), and for each, every
     line naming `reconcile(`, `removeDirtyLane`, or `keepUncommittedWork` at both heads;
  5. operating.md: the hunks between the two heads, and the SHA-256 of its `## Cleaning up`
     section at both heads.
"""
import hashlib, os, re, subprocess, sys

def git(*a):
    return subprocess.run(["git", *a], capture_output=True, text=True)

OLD, NEW, BASE = [git("rev-parse", f"{c}^{{commit}}").stdout.strip() for c in sys.argv[1:4]]
CHANGE = [
    "skills/fix-github-issue/lib/lane.ts",
    "skills/fix-github-issue/lib/resume.ts",
    "skills/fix-github-issue/lib/lane-work.test.ts",
    "skills/burn-down-github-issues/references/operating.md",
]
DOC = CHANGE[3]

def show(commit, path):
    r = git("show", f"{commit}:{path}")
    return r.stdout if r.returncode == 0 else None

def blob(commit, path):
    r = git("rev-parse", f"{commit}:{path}")
    return r.stdout.strip() if r.returncode == 0 else "absent"

print(f"proved head     {OLD}")
print(f"caught-up head  {NEW}")
print(f"merged base     {BASE}")
print()
print("1. the caught-up head")
print("   parents: " + git("rev-list", "--parents", "-n", "1", NEW).stdout.strip().split(" ", 1)[1])
print("   first parent is the proved head: " + str(git("rev-parse", f"{NEW}^1").stdout.strip() == OLD))
print("   second parent is the merged base: " + str(git("rev-parse", f"{NEW}^2").stdout.strip() == BASE))
print("   tree of the caught-up head differs from the merged base only in the files the pull request changes:")
for line in git("diff", "--stat", BASE, NEW).stdout.rstrip().split("\n"):
    print("     " + line)
differing = [f for f in git("diff", "--name-only", OLD, NEW).stdout.split("\n") if f]
print(f"   files that differ between the proved head and the caught-up head ({len(differing)}):")
for f in differing:
    print("     " + f)
print()
print("2. the files the pull request changes")
for f in CHANGE:
    a, b = blob(OLD, f), blob(NEW, f)
    print(f"   {f}\n     proved {a}\n     now    {b}   {'same blob' if a == b else 'DIFFERS'}")
print()

present = set(git("ls-tree", "-r", "--name-only", NEW).stdout.split("\n"))
IMPORT = re.compile(r"(?:import|export)\s+(?:type\s+)?(?:[^'\";]*?\sfrom\s+)?['\"](\.[^'\"]+)['\"]", re.S)
DYNAMIC = re.compile(r"import\(\s*['\"](\.[^'\"]+)['\"]\s*\)")

def imports(path, commit=NEW):
    text = show(commit, path) or ""
    out = []
    for spec in IMPORT.findall(text) + DYNAMIC.findall(text):
        target = os.path.normpath(os.path.join(os.path.dirname(path), spec))
        for cand in (target, target + ".ts", os.path.join(target, "index.ts")):
            if cand in present:
                out.append(cand)
                break
    return out

closure, queue = set(), [f for f in CHANGE if f.endswith(".ts")]
while queue:
    f = queue.pop()
    if f in closure:
        continue
    closure.add(f)
    queue.extend(imports(f))
print("3. what the change's code imports, transitively, at the caught-up head")
print(f"   {len(closure)} files in the closure of lane.ts, resume.ts, and lane-work.test.ts")
hit = sorted(set(differing) & closure)
print(f"   of them, files that differ between the two heads: {len(hit)}" + ("" if not hit else " " + ", ".join(hit)))
changed_closure = [f for f in sorted(closure) if blob(OLD, f) != blob(NEW, f)]
print(f"   of them, files whose blob differs between the two heads: {len(changed_closure)}")
print()

print("4. differing files that import a file of the change")
NAMES = re.compile(r"\breconcile\(|removeDirtyLane|keepUncommittedWork")
for f in differing:
    if not f.endswith(".ts"):
        continue
    reached = [t for t in imports(f) if t in CHANGE]
    if not reached:
        print(f"   {f}: imports no file of the change")
        continue
    print(f"   {f}: imports {', '.join(reached)}")
    for commit, label in ((OLD, "proved"), (NEW, "now   ")):
        lines = (show(commit, f) or "").split("\n")
        for i, l in enumerate(lines, 1):
            if NAMES.search(l) and not l.lstrip().startswith(("//", "*", "/*")):
                print(f"     {label} line {i}: {l.strip()}")
    print("     hunks between the two heads (git diff -U0, headers only):")
    for l in git("diff", "-U0", OLD, NEW, "--", f).stdout.split("\n"):
        if l.startswith("@@"):
            print("       " + l)
print()

print("5. operating.md")
print("   hunks between the two heads:")
for l in git("diff", "-U0", OLD, NEW, "--", DOC).stdout.split("\n"):
    if l.startswith(("@@", "+", "-")) and not l.startswith(("+++", "---")):
        print("     " + l)

def section(commit):
    lines = (show(commit, DOC) or "").split("\n")
    start = lines.index("## Cleaning up")
    end = next(i for i in range(start + 1, len(lines)) if lines[i].startswith("## "))
    text = "\n".join(lines[start:end])
    return start + 1, end, hashlib.sha256(text.encode()).hexdigest()

for commit, label in ((OLD, "proved"), (NEW, "now   ")):
    s, e, h = section(commit)
    print(f"   {label} `## Cleaning up` is lines {s} to {e}, SHA-256 {h}")
print("   the section is the same text at both heads: " + str(section(OLD)[2] == section(NEW)[2]))
