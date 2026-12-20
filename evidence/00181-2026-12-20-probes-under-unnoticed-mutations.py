#!/usr/bin/env python3
"""
For issue #181: the five mutations no repository test notices, put to the two probes.

    python3 00181-2026-12-20-probes-under-unnoticed-mutations.py <checkout> <directory holding the probes>

The checkout must be clean. Each mutation is the one of the same title in
00181-2026-12-20-mutation-runs-per-commit.py: one exact string in pipeline.ts is replaced, the probe
that could observe the difference is run against the checkout, the file is restored with
`git checkout`, and the probe's output is printed as a diff against its output on the unmodified
checkout. An empty diff below the header lines means the probe does not observe the mutation either.
"""
import difflib
import functools
import os
import re
import subprocess
import sys

print = functools.partial(print, flush=True)

checkout = os.path.abspath(sys.argv[1])
probes = os.path.abspath(sys.argv[2])
PIPELINE = "skills/fix-github-issue/lib/pipeline.ts"
LIVE = ["00181-2026-12-20-live-versus-resume-probe-per-commit.ts", "181", "150"]
SEQUENCE = ["00181-2026-12-20-resume-sequence-probe-with-lane-histories.ts"]

MUTATIONS = [
    (
        "a commit with more than two parents can be a catch-up",
        "    if (!first || !second || more.length > 0)\n",
        "    if (!first || !second)\n",
        LIVE,
    ),
    (
        "a merge git cannot make by itself (a conflict) is not turned away for that",
        "    if (merged === null || merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))\n",
        "    if (merged !== null && merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))\n",
        LIVE,
    ),
    (
        "only the last catch-up's movement is judged",
        "  for (const start of starts) {\n",
        "  for (const start of starts.slice(-1)) {\n",
        LIVE,
    ),
    (
        "a resumed lane's reproof counts against the base-refresh cap",
        "      if (stale) refreshes += 1;\n",
        "      refreshes += 1;\n",
        SEQUENCE,
    ),
    (
        "a reacquired proof does not move the card back to review",
        "      if (lost !== null) reacquired = true;\n",
        "",
        SEQUENCE,
    ),
]


def git(*args):
    return subprocess.run(["git", *args], cwd=checkout, capture_output=True, text=True, check=True).stdout


def run(probe):
    done = subprocess.run(
        ["bun", os.path.join(probes, probe[0]), checkout, *probe[1:]], capture_output=True, text=True
    )
    # The fixtures are cut fresh on every run, so the object names of their commits differ from run
    # to run and say nothing; the names the probes give (P, M, lane head) are kept.
    out = re.sub(r"\b[0-9a-f]{12}\b", "<a commit>", done.stdout + done.stderr)
    return done.returncode, out.splitlines()


if git("status", "--porcelain").strip():
    sys.exit("the checkout is not clean")
print("checkout HEAD:", git("rev-parse", "HEAD").strip())
plain = {}
for probe in (LIVE, SEQUENCE):
    code, lines = run(probe)
    plain[probe[0]] = lines
    print(f"unmodified: bun {' '.join(probe[:1])} <checkout> {' '.join(probe[1:])}".rstrip() + f": exit code {code}, {len(lines)} lines")

for title, old, new, probe in MUTATIONS:
    full = os.path.join(checkout, PIPELINE)
    source = open(full).read()
    if source.count(old) != 1:
        sys.exit(f"{title}: its string occurs {source.count(old)} times")
    open(full, "w").write(source.replace(old, new))
    try:
        print(f"\n## {title}")
        print(git("diff", "--unified=0", "--", PIPELINE).split("\n", 4)[4].rstrip())
        code, lines = run(probe)
        print(f"\n$ bun {probe[0]} <checkout> {' '.join(probe[1:])}".rstrip() + f"   (exit code {code})")
        print("$ diff -U1 <probe output, unmodified> <probe output, mutated>")
        diff = list(difflib.unified_diff(plain[probe[0]], lines, "unmodified", "mutated", n=1, lineterm=""))
        for line in diff:
            print(line if len(line) <= 700 else line[:700] + " ...")
        beyond_header = [l for l in diff if l[:1] in "+-" and not l.startswith(("+++", "---")) and "blob:" not in l and "working tree changes" not in l]
        print(f"lines that differ, the header's two aside: {len(beyond_header)}")
    finally:
        git("checkout", "--", PIPELINE)

if git("status", "--porcelain").strip():
    sys.exit("the checkout was left modified")
