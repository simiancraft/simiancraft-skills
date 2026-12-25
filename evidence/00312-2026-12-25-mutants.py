#!/usr/bin/env python3
"""Edits resetLane's opening check one way at a time and runs the lane tests against each edit.

    mutants.py <checkout>

Each edit is one exact text replacement in skills/fix-github-issue/lib/lane.ts (it must match once),
followed by `bun test skills/fix-github-issue/lib/work-lanes.test.ts` and a restore of the file with
`git checkout`. A first run with no edit is the control. For each edit the failing tests are named.
Run it in a scratch checkout: it rewrites a tracked file while it works.
"""
import os
import re
import subprocess
import sys

checkout = os.path.realpath(sys.argv[1])
LANE = "skills/fix-github-issue/lib/lane.ts"
TEST = "skills/fix-github-issue/lib/work-lanes.test.ts"
OPEN = """  const refusal = present(cwd)
    ? (reuseRefusal(ctx, issue, cwd) ?? nestedRefusal(canonicalPath(cwd)))
    : 'nothing is there';
"""
THROW = "  if (refusal) throw new Error(`refusing to reset the lane for #${issue} at ${cwd}: ${refusal}`);\n"
FIRST_IN_TRY = "    const branch = sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd);\n"
END = "      );\n  }\n}\n\n/**\n * The issue's lane, cut detached"
NESTED_THROW = "const nested = nestedRefusal(canonicalPath(cwd));\n    if (nested) throw new Error(`refusing to reset the lane for #${issue} at ${cwd}: ${nested}`);\n"

EDITS = [
    ("M1", "the nested check removed (the opening check as main has it)",
     [(OPEN, "  const refusal = present(cwd) ? reuseRefusal(ctx, issue, cwd) : 'nothing is there';\n")]),
    ("M2", "`??` made `&&`: the nested check is consulted only for a lane the first check already refuses",
     [("(reuseRefusal(ctx, issue, cwd) ?? nestedRefusal(canonicalPath(cwd)))",
       "(reuseRefusal(ctx, issue, cwd) && nestedRefusal(canonicalPath(cwd)))")]),
    ("M3", "the nested check given the path as passed, not its canonical form",
     [("nestedRefusal(canonicalPath(cwd))", "nestedRefusal(cwd)")]),
    ("M4", "the two checks in the other order",
     [("(reuseRefusal(ctx, issue, cwd) ?? nestedRefusal(canonicalPath(cwd)))",
       "(nestedRefusal(canonicalPath(cwd)) ?? reuseRefusal(ctx, issue, cwd))")]),
    ("M5", "the nested check moved inside the try block, where its throw is caught and logged",
     [(OPEN, "  const refusal = present(cwd) ? reuseRefusal(ctx, issue, cwd) : 'nothing is there';\n"),
      (FIRST_IN_TRY, "    " + NESTED_THROW + FIRST_IN_TRY)]),
    ("M6", "the nested check moved below the reset, after the clean has run, and thrown from there",
     [(OPEN, "  const refusal = present(cwd) ? reuseRefusal(ctx, issue, cwd) : 'nothing is there';\n"),
      (END, "      );\n  }\n  " + NESTED_THROW.replace("\n    if", "\n  if") + "}\n\n/**\n * The issue's lane, cut detached")]),
    ("M7", "the refusal logged and the function returned, instead of thrown",
     [(THROW, "  if (refusal) {\n    ctx.log(`refusing to reset the lane for #${issue} at ${cwd}: ${refusal}`);\n    return;\n  }\n")]),
    ("M8", "the nested check applied only when the lane's root itself is the checkout",
     [("nestedRefusal(canonicalPath(cwd))",
       "(nestedCheckout(canonicalPath(cwd)) === canonicalPath(cwd) ? nestedRefusal(canonicalPath(cwd)) : null)")]),
    ("M9", "the nested check applied only when the checkout lies below the lane's root",
     [("nestedRefusal(canonicalPath(cwd))",
       "(nestedCheckout(canonicalPath(cwd)) !== canonicalPath(cwd) ? nestedRefusal(canonicalPath(cwd)) : null)")]),
]


def run_tests():
    env = dict(os.environ, NO_COLOR="1")
    try:
        done = subprocess.run(["bun", "test", TEST], cwd=checkout, env=env, capture_output=True, text=True, timeout=600)
    except subprocess.TimeoutExpired:
        return None, [], "never ended (600 s)"
    text = done.stdout + done.stderr
    failed = sorted(set(re.findall(r"^\(fail\) (.*?)(?: \[[0-9.]+ms\])?$", text, re.M)))
    counts = " ".join(re.findall(r"^\s*(\d+ (?:pass|fail))$", text, re.M))
    return done.returncode, failed, counts


def restore():
    subprocess.run(["git", "checkout", "--", LANE], cwd=checkout, check=True)


head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=checkout, capture_output=True, text=True).stdout.strip()
print(f"# checkout HEAD: {head}")
print(f"# each row: bun test {TEST}")
restore()
code, failed, counts = run_tests()
print(f"control (no edit): exit {code}; {counts}")
killed = 0
survived = []
for name, what, pairs in EDITS:
    path = os.path.join(checkout, LANE)
    source = open(path).read()
    for old, new in pairs:
        assert source.count(old) == 1, (name, old[:60], source.count(old))
        source = source.replace(old, new)
    open(path, "w").write(source)
    try:
        code, failed, counts = run_tests()
    finally:
        restore()
    new_tests = [t for t in failed if "resets no lane" in t]
    print(f"\n{name}: {what}")
    print(f"  exit {code}; {counts}")
    if failed:
        killed += 1
        print(f"  failing tests ({len(failed)}), of which the two this change adds: {len(new_tests)}")
        for test in failed:
            print(f"    (fail) {test}")
    else:
        survived.append(name)
        print("  no test failed")
print(f"\ntally: {len(EDITS)} edits; a test failed for {killed}; none failed for {len(survived)} ({' '.join(survived) or 'none'})")
