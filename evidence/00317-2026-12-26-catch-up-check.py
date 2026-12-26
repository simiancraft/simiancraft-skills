#!/usr/bin/env python3
"""catch-up-check.py <old base> <proved head> <caught-up head>     (from any clone holding all three)

What merges of the base brought under a proof captured at <proved head>, read with git alone;
nothing is checked out or written. It prints:
  1. the first-parent chain from the proved head to the caught-up head, and the base each merge took;
  2. the files that differ between the two heads, and whether any is a file every proof rests on
     (lockfile, package manifest, type, lint, or CI configuration);
  3. each file the change touches (old base to proved head): its blob at both heads, and the
     patch-id of the change's own diff against the old base and against the new base;
  4. the relative-import closure of the change's TypeScript files at the caught-up head, which
     files of it differ between the two heads, and the top-level functions whose text differs;
  5. for each such file, the names the change's production files import from it, and whether the
     text of each imported function differs.
"""
import os, re, subprocess, sys

def git(*a):
    return subprocess.run(["git", *a], capture_output=True, text=True)

def out(*a):
    return git(*a).stdout.strip()

OB, OH, NH = [out("rev-parse", f"{c}^{{commit}}") for c in sys.argv[1:4]]

def show(commit, path):
    r = git("show", f"{commit}:{path}")
    return r.stdout if r.returncode == 0 else None

def blob(commit, path):
    r = git("rev-parse", f"{commit}:{path}")
    return r.stdout.strip() if r.returncode == 0 else "absent"

def patch_id(a, b, *paths):
    diff = git("diff", a, b, "--", *paths).stdout
    r = subprocess.run(["git", "patch-id", "--stable"], input=diff, capture_output=True, text=True)
    return r.stdout.split(" ")[0] if r.stdout else "(no diff)"

print(f"old base        {OB}")
print(f"proved head     {OH}")
print(f"caught-up head  {NH}")
print()
print("1. from the proved head to the caught-up head, first parents only")
chain = out("rev-list", "--first-parent", "--reverse", f"{OH}..{NH}").split("\n")
NB = OB
ok = True
for c in chain:
    parents = out("rev-list", "--parents", "-n", "1", c).split(" ")[1:]
    if len(parents) != 2:
        ok = False
        print(f"   {c}  NOT a merge: {out('log', '-1', '--format=%s', c)}")
        continue
    is_base = git("merge-base", "--is-ancestor", NB, parents[1]).returncode == 0
    ok = ok and is_base
    print(f"   {c}  merge; second parent {parents[1]} ({'a later base' if is_base else 'NOT a descendant of the base before it'})")
    NB = parents[1]
print(f"   every commit after the proved head is a merge of a later base: {ok}")
print(f"   new base        {NB}")
print(f"   merge-base of the caught-up head and the new base is the new base: {out('merge-base', NH, NB) == NB}")
print("   pull requests the base gained (first parents of the new base since the old base):")
for line in out("log", "--first-parent", "--format=%h %s", f"{OB}..{NB}").split("\n"):
    print("     " + line)
print()

differing = [f for f in out("diff", "--name-only", OH, NH).split("\n") if f]
GLOBAL = re.compile(r"(^|/)(bun\.lockb?|package\.json|tsconfig[^/]*\.json|biome\.jsonc?|bunfig\.toml)$|^\.github/workflows/")
print(f"2. files that differ between the proved head and the caught-up head ({len(differing)})")
for f in differing:
    print("     " + f)
hits = [f for f in differing if GLOBAL.search(f)]
print(f"   lockfile, package manifest, type, lint, or CI configuration among them: {hits if hits else 'none'}")
print()

change = [f for f in out("diff", "--name-only", OB, OH).split("\n") if f]
print(f"3. the {len(change)} files the change touches (old base to proved head)")
same = 0
for f in change:
    a, b = blob(OH, f), blob(NH, f)
    same += a == b
    print(f"   {f}\n     proved {a}\n     now    {b}   {'same blob' if a == b else 'DIFFERS'}")
print(f"   same blob at both heads: {same} of {len(change)}")
whole_old, whole_new = patch_id(OB, OH), patch_id(NB, NH)
print(f"   patch-id of the whole change against the old base: {whole_old}")
print(f"   patch-id of the whole change against the new base: {whole_new}   {'the same' if whole_old == whole_new else 'DIFFERS'}")
print(f"   files in `git diff <new base> <caught-up head>`: {len([f for f in out('diff', '--name-only', NB, NH).split(chr(10)) if f])}; the same set as the change's: {sorted(out('diff', '--name-only', NB, NH).split(chr(10))) == sorted(change)}")
for f in change:
    if blob(OH, f) != blob(NH, f):
        a, b = patch_id(OB, OH, f), patch_id(NB, NH, f)
        print(f"   {f}: patch-id of its own diff, old pair {a}; new pair {b}   {'the same' if a == b else 'DIFFERS'}")
        print("     hunks between the two heads (what the base brought to this file):")
        for line in git("diff", "-U0", OH, NH, "--", f).stdout.split("\n"):
            if line.startswith("@@"):
                print("       " + line[:150])
print()

present = set(out("ls-tree", "-r", "--name-only", NH).split("\n"))
IMPORT = re.compile(r"(?:import|export)\s+(?:type\s+)?(?:[^'\";]*?\sfrom\s+)?['\"](\.[^'\"]+)['\"]", re.S)
DYNAMIC = re.compile(r"import\(\s*['\"](\.[^'\"]+)['\"]\s*\)")

def imports(path):
    text = show(NH, path) or ""
    found = [m.group(1) for m in IMPORT.finditer(text)] + [m.group(1) for m in DYNAMIC.finditer(text)]
    return {p for p in (os.path.normpath(os.path.join(os.path.dirname(path), s)) for s in found) if p in present}

def closure(roots):
    seen, todo = set(roots), list(roots)
    while todo:
        for p in imports(todo.pop()):
            if p not in seen:
                seen.add(p)
                todo.append(p)
    return seen

ts = [f for f in change if f.endswith(".ts")]
prod = [f for f in ts if not f.endswith(".test.ts")]
tests = [f for f in ts if f.endswith(".test.ts")]
whole = closure(ts)
reached = sorted(f for f in differing if f in whole)
print(f"4. the relative-import closure of the change's {len(ts)} TypeScript files at the caught-up head: {len(whole)} files")
print(f"   production files of the change: {', '.join(prod)}")
print(f"   files of the closure that differ between the two heads ({len(reached)}):")

def functions(commit, path):
    text = show(commit, path) or ""
    found = {}
    name, body = None, []
    for line in text.split("\n"):
        m = re.match(r"^(?:export )?(?:async )?function\*? ([A-Za-z0-9_]+)", line)
        if m and name is None:
            name, body = m.group(1), []
        if name is not None:
            body.append(line)
            if line == "}":
                found[name] = "\n".join(body)
                name = None
    return found

changed_fns = {}
for f in reached:
    old, new = functions(OH, f), functions(NH, f)
    added = sorted(n for n in new if n not in old)
    gone = sorted(n for n in old if n not in new)
    edited = sorted(n for n in new if n in old and new[n] != old[n])
    changed_fns[f] = (set(added), set(edited), set(new))
    via = sorted(r for r in ts if f in closure([r]))
    print(f"     {f}")
    print(f"       reached from: {', '.join(os.path.basename(v) for v in via)}")
    print(f"       functions added: {', '.join(added) or 'none'}; removed: {', '.join(gone) or 'none'}; text differs: {', '.join(edited) or 'none'}")
others = sorted(f for f in differing if f not in whole)
print(f"   differing files outside the closure ({len(others)}):")
for f in others:
    print("     " + f)
print()

print("5. what the change's production files import from the differing files of the closure")
NAMED = re.compile(r"import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['\"](\.[^'\"]+)['\"]", re.S)
any_direct = False
for p in prod:
    text = show(NH, p) or ""
    for m in NAMED.finditer(text):
        target = os.path.normpath(os.path.join(os.path.dirname(p), m.group(2)))
        if target not in reached:
            continue
        any_direct = True
        names = [n.strip().split(" as ")[0].replace("type ", "").strip() for n in m.group(1).split(",") if n.strip()]
        added, edited, known = changed_fns[target]
        print(f"   {p} imports from {target}:")
        for n in names:
            state = "text differs between the heads" if n in edited else "added by the base" if n in added else "same text at both heads" if n in known else "not a top-level function (a type or a constant)"
            calls = len(re.findall(r"\b" + re.escape(n) + r"\(", text))
            print(f"     {n}: {state}; call sites in {os.path.basename(p)}: {calls}")
if not any_direct:
    print("   none of the change's production files imports a differing file directly; each is reached through another module")
