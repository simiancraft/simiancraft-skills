#!/usr/bin/env python3
"""Compares each stored reading sheet with the sheet regenerated at another commit.

usage: 00313-2026-12-25-sheet-compare.py <stored dir> <stored suffix, e.g. at-39af50c> <regenerated sheets dir>

A regenerated sheet is `<dir>/<old|new>/<name>.md`; a stored one is
`00313-2026-12-25-revisit-trial-sheet-<name>-<suffix>.md`. For each stored sheet it prints whether
the two are byte-identical. Where they are not, it masks four fields, each of which is the clock or
a random value of the run that built the sheet, and compares again: `at=<time>`, `expires=<time>`,
and `token=<uuid>` in the marker of a claim or release comment, and the `"at":"<time>"` a record
comment carries. Anything left differing is printed, character run by character run, and the
script exits 1.
"""
import difflib, glob, os, re, sys
stored_dir, suffix, regen = sys.argv[1:4]
PRE = "00313-2026-12-25-revisit-trial-sheet-"
TIME = r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"
MASKS = [
    ("at", re.compile(rf"\bat={TIME}")),
    ("expires", re.compile(rf"\bexpires={TIME}")),
    ("token", re.compile(r"\btoken=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")),
    ("record", re.compile(rf'\\"at\\":\\"{TIME}')),
]
def mask(text):
    counts = {}
    for name, pattern in MASKS:
        text, counts[name] = pattern.subn(f"{name}=<masked>", text)
    return text, counts
total = identical = masked_identical = 0
for path in sorted(glob.glob(os.path.join(stored_dir, f"{PRE}*-{suffix}.md"))):
    name = os.path.basename(path)[len(PRE):-len(f"-{suffix}.md")]
    other = os.path.join(regen, name.split("-")[0], f"{name}.md")
    a = open(path, encoding="utf-8").read()
    b = open(other, encoding="utf-8").read()
    total += 1
    if a == b:
        identical += 1
        masked_identical += 1
        print(f"{name}: byte-identical ({len(a)} characters)")
        continue
    lines = sum(1 for x, y in zip(a.split("\n"), b.split("\n")) if x != y)
    (ma, ca), (mb, cb) = mask(a), mask(b)
    ok = ma == mb and ca == cb
    masked_identical += ok
    print(f"{name}: {len(a)} and {len(b)} characters; {lines} line(s) differ; masked in each: "
          f"{ca['at']} at, {ca['expires']} expires, {ca['token']} token, {ca['record']} record; identical once masked: {'yes' if ok else 'NO'}")
    if not ok:
        for x, y in zip(ma.split("\n"), mb.split("\n")):
            if x == y:
                continue
            for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, x, y, autojunk=False).get_opcodes():
                if tag != "equal":
                    print(f"    ...{x[max(0, i1 - 40):i1]!r} stored {x[i1:i2]!r} regenerated {y[j1:j2]!r}")
print()
print(f"stored sheets: {total}; byte-identical: {identical}; identical once the four fields are masked: {masked_identical}")
sys.exit(0 if masked_identical == total else 1)
