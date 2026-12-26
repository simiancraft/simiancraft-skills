#!/usr/bin/env python3
"""passed-edits-v4.py <scratch checkout of the head> <scene-probe.sh> <scene-probe.ts.part> <commit> <scenes at the head> <id,id,...> <mutants-v4.py, in the directory of this script>  (v3, and an edit may be a list of replacements)
For each named edit of mutants-v3.py (the ones no committed test noticed), applies it, runs the scene
probe, and prints which scenes then read differently from the unedited head, with the lines."""
import subprocess, sys, os, importlib.util, tempfile, difflib
co, runner, part, commit, headfile, ids, mutants = sys.argv[1:8]
sys.argv = [sys.argv[0], co]
spec = importlib.util.spec_from_file_location('mutants', os.path.join(os.path.dirname(os.path.abspath(__file__)), os.path.basename(mutants)))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
def load(p):
    d = {}; cur = None
    for l in open(p).read().split('\n'):
        if l.startswith('## '): cur = l[3:6]; d[cur] = []
        elif cur and l: d[cur].append(l)
    return d
head = load(headfile)
print('# checkout HEAD: ' + subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=co, capture_output=True, text=True).stdout.strip())
print('# each edit is applied, the scene probe is run, and its scenes are compared with the unedited head\'s', flush=True)
for id_, f, what, old, new in m.M:
    if id_ not in ids.split(','): continue
    path = os.path.join(m.lib, f); src = open(path).read()
    pairs = old if isinstance(old, list) else [(old, new)]
    assert all(src.count(o) == 1 for o, _ in pairs), id_
    edited = src
    for o, r in pairs: edited = edited.replace(o, r)
    out = tempfile.mktemp(prefix='passed-edit-')
    open(path, 'w').write(edited)
    try:
        subprocess.run(['bash', runner, co, part, commit, out], capture_output=True, text=True, timeout=300)
    finally:
        open(path, 'w').write(src)
    got = load(out) if os.path.exists(out) else {}
    differ = [k for k in head if got.get(k) != head[k]]
    print(f'{id_} {what}')
    print(f'    scenes that read differently from the head: {" ".join(differ) if differ else "none"}')
    for k in differ:
        for l in difflib.unified_diff(head[k], got.get(k, ['(no output)']), lineterm='', n=0):
            if l.startswith(('---', '+++', '@@')): continue
            print(f'      {k} {"head  " if l[0] == "-" else "edited"} {l[1:].strip()[:230]}')
    for x in (out, out + '.run'):
        if os.path.exists(x): os.remove(x)
