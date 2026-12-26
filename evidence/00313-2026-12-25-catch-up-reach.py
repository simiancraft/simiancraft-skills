#!/usr/bin/env python3
"""How far a merge of main reaches into the carve skill, read from two commits with git alone.

usage: python3 00313-2026-12-25-catch-up-reach.py <old head> <new head>     (from any clone holding both)

It follows the relative imports of every file under skills/carve-github-issue at the new head,
transitively, and prints which files of that closure differ between the two commits. For each
that differs it prints the top-level functions whose text changed and whether the import that
reaches it is `import type` only. It then prints the diff of the two changed functions the carve
folder calls, each call of `runAgent` in the folder with its argument count, and whether the
files the carried receipts rest on are the same blobs. Nothing is checked out or written.
"""
import os, re, subprocess, sys
OLD, NEW = [subprocess.check_output(["git", "rev-parse", f"{c}^{{commit}}"], text=True).strip() for c in sys.argv[1:3]]
C = "skills/carve-github-issue"
def git(*a):
    return subprocess.run(["git", *a], capture_output=True, text=True)
def show(commit, path):
    r = git("show", f"{commit}:{path}")
    return r.stdout if r.returncode == 0 else None
def blob(commit, path):
    r = git("rev-parse", f"{commit}:{path}")
    return r.stdout.strip() if r.returncode == 0 else "absent"
files = git("ls-tree", "-r", "--name-only", NEW).stdout.split("\n")
present = set(files)
IMPORT = re.compile(r"(?:import|export)\s+(type\s+)?(?:[^'\";]*?\sfrom\s+)?['\"](\.[^'\"]+)['\"]", re.S)
DYNAMIC = re.compile(r"import\(\s*['\"](\.[^'\"]+)['\"]\s*\)")
def imports(path):
    text = show(NEW, path) or ""
    out = []
    for m in IMPORT.finditer(text):
        out.append((os.path.normpath(os.path.join(os.path.dirname(path), m.group(2))), bool(m.group(1))))
    for m in DYNAMIC.finditer(text):
        out.append((os.path.normpath(os.path.join(os.path.dirname(path), m.group(1))), False))
    return [(p, t) for p, t in out if p in present]
roots = [f for f in files if f.startswith(C + "/") and f.endswith(".ts")]
prod_roots = [f for f in roots if not f.endswith(".test.ts")]
def closure(start):
    # value-reach: True when some chain of imports that are not `import type` reaches the file
    reach = {f: True for f in start}
    queue = list(start)
    while queue:
        f = queue.pop()
        for p, type_only in imports(f):
            value = reach[f] and not type_only
            if p not in reach or (value and not reach[p]):
                reach[p] = value
                queue.append(p)
    return reach
def names(text):
    return re.findall(r"^(?:export )?(?:async )?function ([A-Za-z0-9_]+)", text or "", re.M)
def fn(text, name):
    m = re.search(rf"^(?:export )?(?:async )?function {name}[(<].*?^}}$", text or "", re.M | re.S)
    return m.group(0) if m else ""
print(f"old head: {OLD}\nnew head: {NEW}\n")
for label, start in (("every .ts file of the carve folder, tests included", roots), ("the carve folder without its test files", prod_roots)):
    reach = closure(start)
    changed = sorted(f for f in reach if blob(OLD, f) != blob(NEW, f))
    print(f"1. Import closure of {label}: {len(reach)} files; {len(changed)} differ between the two heads")
    for f in changed:
        old, new = show(OLD, f), show(NEW, f)
        moved = [n for n in sorted(set(names(old)) | set(names(new))) if fn(old, n) != fn(new, n)]
        print(f"   {f}")
        print(f"     reached by: {'a value import' if reach[f] else 'type-only imports (nothing of it runs)'}")
        print(f"     top-level functions whose text differs: {', '.join(moved) or '(none)'}")
    print()
incoming = git("diff", "--name-only", OLD, NEW).stdout.split()
reach = closure(roots)
outside = [f for f in incoming if f not in reach]
print(f"2. Incoming files outside that closure ({len(outside)} of {len(incoming)}):")
for f in outside:
    print(f"   {f}")
print()
print("3. The two changed functions the carve folder calls, old head against new head")
for path, name in (("skills/fix-github-issue/lib/agent.ts", "runAgent"), ("skills/fix-github-issue/lib/agent.ts", "runAgentOnce"), ("skills/fix-github-issue/lib/config.ts", "loadProjectConfig")):
    a, b = fn(show(OLD, path), name).split("\n"), fn(show(NEW, path), name).split("\n")
    print(f"   {name} in {path}: {len(a)} lines, then {len(b)}")
    import difflib
    for line in difflib.unified_diff(a, b, lineterm="", n=0):
        if line.startswith(("---", "+++", "@@")):
            continue
        print(f"     {line}")
print()
print("4. Every call of runAgent under the carve folder at the new head, with its argument count")
print("   (the new `environment` parameter is the eighth; a call with fewer leaves it unset)")
checks = failed = 0
def ok(cond, text):
    global checks, failed
    checks += 1
    failed += not cond
    print(f"  {'ok  ' if cond else 'FAIL'}  {text}")
for f in roots:
    text = show(NEW, f)
    for m in re.finditer(r"\brunAgent\(", text):
        depth, i, args, cur = 1, m.end(), 0, ""
        while depth:
            ch = text[i]
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
            if depth == 1 and ch == ",":
                args += bool(cur.strip()); cur = ""
            elif depth:
                cur += ch
            i += 1
        args += bool(cur.strip())
        line = text.count("\n", 0, m.start()) + 1
        ok(args < 8, f"{f}:{line} passes {args} arguments")
print()
print("5. Files the carried receipts rest on: the same blob at both heads")
for f in ("skills/fix-github-issue/lib/engines.ts", "skills/fix-github-issue/lib/fixture-runner.ts", "skills/fix-github-issue/lib/context.ts",
          f"{C}/prompts/revisit.md", f"{C}/prompts/confirm-carve.md", f"{C}/prompts/carve.md", f"{C}/references/seams.md",
          f"{C}/references/the-record.md", f"{C}/references/lifecycle.md", f"{C}/lib/record.ts", f"{C}/lib/knife.ts", f"{C}/lib/carve.ts",
          f"{C}/lib/knife.test.ts", f"{C}/lib/carve.test.ts", f"{C}/lib/validate.test.ts", f"{C}/lib/fake-tracker.ts", f"{C}/lib/tree.ts"):
    ok(blob(OLD, f) == blob(NEW, f) != "absent", f"{f} ({blob(NEW, f)[:12]})")
for name in ("agentCommand", "renderPrompt", "freshScratch", "readResult", "logTail"):
    a, b = fn(show(OLD, "skills/fix-github-issue/lib/agent.ts"), name), fn(show(NEW, "skills/fix-github-issue/lib/agent.ts"), name)
    ok(a == b and a != "", f"agent.ts function {name} has the same text at both heads")
ok(blob(OLD, C) == blob(NEW, C), f"the whole {C} folder is the same tree at both heads ({blob(NEW, C)[:12]})")
for f in ("bun.lock", "package.json", "biome.jsonc", "tsconfig.json", "bunfig.toml", "burn-down-github-issues.config.ts", ".github/workflows/ci.yml"):
    ok(blob(OLD, f) == blob(NEW, f) != "absent", f"{f} ({blob(NEW, f)[:12]})")
print(f"\nchecks: {checks}; failed: {failed}")
sys.exit(1 if failed else 0)
