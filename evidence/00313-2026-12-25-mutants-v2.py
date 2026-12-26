#!/usr/bin/env python3
"""One text edit at a time to the three production files of the change, then the three test
files that cover them. M01 to M21 are the edits of 00313-2026-12-25-mutants.py, unchanged; M22 to M27
are new and edit the validator's owner check, the line the test added in da067ef exercises. Run from the root of a scratch checkout of the commit under test:

    python3 mutants.py

Each row: the edit, whether any committed test failed (caught) or all passed (passed), and the
names of the failing tests. The file is restored with `git checkout` after every edit.
"""
import re
import subprocess
import sys

LIB = "skills/carve-github-issue/lib/"
TESTS = [LIB + "knife.test.ts", LIB + "carve.test.ts", LIB + "validate.test.ts"]

# (id, file, find, replace, what the edit does)
EDITS = [
    ("M01", "record.ts",
     "const live = cited === BODY_CITE ? hash === tree.issue.bodyHash : commentHashes.has(cited);",
     "const live = commentHashes.has(cited);",
     "buildLedger: the base's rule, a withdrawal stands only on a comment"),
    ("M02", "record.ts",
     "cited === BODY_CITE ? hash === tree.issue.bodyHash : commentHashes.has(cited)",
     "cited === BODY_CITE ? true : commentHashes.has(cited)",
     "buildLedger: a body cite stands whatever the body's hash"),
    ("M03", "record.ts",
     "cited === BODY_CITE ? hash === tree.issue.bodyHash : commentHashes.has(cited)",
     "cited === BODY_CITE ? hash !== tree.issue.bodyHash : commentHashes.has(cited)",
     "buildLedger: a body cite stands only when the hash differs"),
    ("M04", "record.ts",
     "cited === BODY_CITE ? hash === tree.issue.bodyHash : commentHashes.has(cited)",
     "cited === BODY_CITE ? hash === tree.issue.bodyHash || commentHashes.has(cited) : commentHashes.has(cited)",
     "buildLedger: equal behaviour (no comment is ever named `body`); a control that should pass"),
    ("M05", "record.ts",
     "return live ? row : { ...row, status: 'open', cite: undefined };",
     "return live ? row : { ...row, status: 'open' };",
     "buildLedger: a reopened row keeps its old cite"),
    ("M06", "record.ts",
     "row.status === 'withdrawn' && row.cite?.split('#')[0].trim() === BODY_CITE",
     "row.cite?.split('#')[0].trim() === BODY_CITE",
     "stampBodyCites: pins a row of any status"),
    ("M07", "record.ts",
     "row.cite?.split('#')[0].trim() === BODY_CITE",
     "row.cite === BODY_CITE",
     "stampBodyCites: pins only the bare word, so an older `body#hash` is left as written"),
    ("M08", "record.ts",
     "row.cite?.split('#')[0].trim() === BODY_CITE",
     "row.cite?.split('#')[0] === BODY_CITE",
     "stampBodyCites: no trim of the carver's cite"),
    ("M09", "record.ts",
     "? { ...row, cite: `${BODY_CITE}#${bodyHash}` }",
     "? { ...row, cite: BODY_CITE }",
     "stampBodyCites: writes the bare word, no hash"),
    ("M10", "record.ts",
     "  return ledger.map((row) =>\n    row.status === 'withdrawn'",
     "  return ledger.slice(0, 1).map((row) =>\n    row.status === 'withdrawn'",
     "stampBodyCites: keeps only the first row of the ledger"),
    ("M11", "knife.ts",
     "ledger: stampBodyCites(checked.carving.ledger, tree.issue.bodyHash),",
     "ledger: checked.carving.ledger,",
     "runCarver: the answer's ledger is not pinned"),
    ("M12", "knife.ts",
     "ledger: stampBodyCites(checked.carving.ledger, tree.issue.bodyHash),",
     "ledger: stampBodyCites(checked.carving.ledger, tree.issue.title),",
     "runCarver: pins to something other than the body's hash"),
    ("M13", "carve.ts",
     "  if (options.mode === 'revisit')\n    for (const row of options.tree.record?.ledger ?? [])",
     "  if (options.mode !== 'revisit')\n    for (const row of options.tree.record?.ledger ?? [])",
     "validateCarving: the dropped-row fault fires in carve mode instead of revisit mode"),
    ("M14", "carve.ts",
     "  if (options.mode === 'revisit')\n    for (const row of options.tree.record?.ledger ?? [])",
     "  if (false as boolean)\n    for (const row of options.tree.record?.ledger ?? [])",
     "validateCarving: the dropped-row fault never fires"),
    ("M15", "carve.ts",
     "  if (options.mode === 'revisit')\n    for (const row of options.tree.record?.ledger ?? [])",
     "  for (const row of options.tree.record?.ledger ?? [])",
     "validateCarving: the dropped-row fault fires in every mode"),
    ("M16", "carve.ts",
     "if (row.status === 'withdrawn' && !criteriaIds.has(row.id))\n        faults.push(\n          `criterion",
     "if (!criteriaIds.has(row.id))\n        faults.push(\n          `criterion",
     "validateCarving: a dropped row of any status is a fault"),
    ("M17", "carve.ts",
     "if (row.status === 'withdrawn' && !criteriaIds.has(row.id))\n        faults.push(\n          `criterion",
     "if (row.status === 'withdrawn')\n        faults.push(\n          `criterion",
     "validateCarving: a withdrawn row is a fault even when kept"),
    ("M18", "carve.ts",
     "if (!owned.has(id) && !options.withdrawn.has(id) && !deferred.some((d) => d.criterion === id))",
     "if (!owned.has(id) && !deferred.some((d) => d.criterion === id))",
     "validateCut: the single adopted child must own a withdrawn criterion too (the base's rule)"),
    ("M19", "carve.ts",
     "if (!owned.has(id) && !options.withdrawn.has(id) && !deferred.some((d) => d.criterion === id))",
     "if (!owned.has(id) && options.withdrawn.has(id) && !deferred.some((d) => d.criterion === id))",
     "validateCut: the exemption is inverted"),
    ("M20", "carve.ts",
     ".filter((row) => isObject(row) && row.status === 'withdrawn')\n          .map((row) => String(row.id)),",
     ".filter((row) => isObject(row))\n          .map((row) => String(row.id)),",
     "validateCarving: every ledger row counts as withdrawn for the single-adopted-child rule"),
    ("M21", "carve.ts",
     "faults.push(`ledger ${row.id} is withdrawn without citing a comment or the body`);",
     "faults.push(`ledger ${row.id} is withdrawn without citing a comment`);",
     "validateCarving: the base's wording of the no-cite fault"),
    ("M22", "carve.ts",
     "if (row.status === 'withdrawn' || row.status === 'deferred') continue;",
     "if (row.status === 'deferred') continue;",
     "validateCarving, owner check: a withdrawn row needs an owner like any other"),
    ("M23", "carve.ts",
     "if (row.status === 'withdrawn' || row.status === 'deferred') continue;",
     "if (row.status === 'withdrawn') continue;",
     "validateCarving, owner check: a deferred row needs an owner"),
    ("M24", "carve.ts",
     "if (row.status === 'withdrawn' || row.status === 'deferred') continue;",
     "if (owner === undefined) continue;",
     "validateCarving, owner check: no unowned row is a fault, whatever its status"),
    ("M25", "carve.ts",
     "if (row.status === 'withdrawn' || row.status === 'deferred') continue;",
     "if (row.status === 'withdrawn' || row.status === 'deferred' || row.status === 'open') continue;",
     "validateCarving, owner check: an open row may go unowned too"),
    ("M26", "carve.ts",
     "if (row.status === 'withdrawn' || row.status === 'deferred') continue;",
     "if (row.status === 'withdrawn' || row.status === 'deferred' || row.status === 'orphaned') continue;",
     "validateCarving, owner check: an orphaned row may go unowned too"),
    ("M27", "carve.ts",
     "if (row.status === 'withdrawn' || row.status === 'deferred') continue;",
     "if (row.status === 'withdrawn' || row.status === 'deferred' || row.status === 'completed') continue;",
     "validateCarving, owner check: a completed row may go unowned too"),
]


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=300)


def main():
    head = run(["git", "rev-parse", "HEAD"]).stdout.strip()
    print(f"commit: {head}")
    print(f"tests: bun test {' '.join(TESTS)}")
    clean = run(["bun", "test", *TESTS])
    tail = [line for line in (clean.stdout + clean.stderr).splitlines() if re.match(r"\s*\d+ (pass|fail)", line)]
    print(f"unedited: exit {clean.returncode}; {'; '.join(t.strip() for t in tail)}")
    caught = passed = 0
    for mid, name, find, replace, what in EDITS:
        path = LIB + name
        src = open(path).read()
        n = src.count(find)
        if n != 1:
            print(f"{mid} NOT APPLIED: found the text {n} times in {name}")
            sys.exit(1)
        open(path, "w").write(src.replace(find, replace))
        try:
            out = run(["bun", "test", *TESTS])
        finally:
            subprocess.run(["git", "checkout", "-q", "--", path], check=True)
        text = out.stdout + out.stderr
        failing = sorted(set(re.findall(r"^\(fail\) (.*?)(?: \[[\d.]+ms\])?$", text, re.M)))
        verdict = "caught" if out.returncode != 0 else "passed"
        if out.returncode != 0:
            caught += 1
        else:
            passed += 1
        print(f"{mid} {verdict} (exit {out.returncode}) {name}: {what}")
        for f in failing:
            print(f"      fails: {f}")
        if out.returncode != 0 and not failing:
            last = [line for line in text.splitlines() if line.strip()][-3:]
            print(f"      no test line; last output: {' | '.join(last)}")
    print(f"total: {len(EDITS)} edits, {caught} caught, {passed} passed")


main()
