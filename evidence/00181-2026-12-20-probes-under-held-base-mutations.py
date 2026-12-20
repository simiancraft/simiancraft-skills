#!/usr/bin/env python3
"""
For issue #181: mutations of the change put to the probes, at the head that holds a lane to one
commit of the base.

    python3 00181-2026-12-20-probes-under-held-base-mutations.py <checkout> <directory holding the probes>

The checkout must be clean. Each mutation is the one of the same title in
00181-2026-12-20-mutation-runs-with-held-base.py: one exact string in pipeline.ts is replaced, the
probe that could observe the difference is run against the checkout, the file is restored with
`git checkout`, and the probe's output is printed as a diff against its output on the unmodified
checkout. An empty diff below the header lines means the probe does not observe the mutation either.

The first five are the mutations no repository test notices at facbe2e or here (9, 14, 17, 24, 25).
The next three are the new rule taken out three ways (26, 27, 28), which tests do notice; the probe
shows what each would have kept. The last (29) is the one new mutation no test notices.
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
SEQUENCE = ["00181-2026-12-20-resume-sequence-probe-with-held-base-histories.ts"]
HELD = ["00181-2026-12-20-held-base-probe-against-per-merge-record.ts", "181", "200"]

MUTATIONS = [
    (
        "9. a commit with more than two parents can be a catch-up",
        "    if (!first || !second || more.length > 0)\n",
        "    if (!first || !second)\n",
        LIVE,
    ),
    (
        "14. a merge git cannot make by itself (a conflict) is not turned away for that",
        "    if (merged === null || merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))\n",
        "    if (merged !== null && merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))\n",
        LIVE,
    ),
    (
        "17. only the last catch-up's movement is judged",
        "  for (const start of starts) {\n",
        "  for (const start of starts.slice(-1)) {\n",
        LIVE,
    ),
    (
        "24. a resumed lane's reproof counts against the base-refresh cap",
        "      if (stale) refreshes += 1;\n",
        "      refreshes += 1;\n",
        SEQUENCE,
    ),
    (
        "25. a reacquired proof does not move the card back to review",
        "      if (lost !== null) reacquired = true;\n",
        "",
        SEQUENCE,
    ),
    (
        "26. a lane head may hold several commits of the base: the first one git names is measured from, at the head and at every head a catch-up started from",
        "  if (others.length > 0)\n",
        "  if (false && others.length > 0)\n",
        HELD,
    ),
    (
        "27. the lane's head may hold several commits of the base (as before this commit); the heads catch-ups started from are still held to one",
        "  const held = heldBase(ctx, cwd, head, baseTip);\n  if (typeof held !== 'string') return held;\n",
        "  const held = probeGit(cwd, ['merge-base', head, baseTip]) ?? '';\n",
        HELD,
    ),
    (
        "28. a head a catch-up started from may hold several commits of the base; only the lane's head is held to one",
        "    const startedFrom = heldBase(ctx, cwd, first, baseTip);\n    if (typeof startedFrom !== 'string') return startedFrom;\n",
        "",
        HELD,
    ),
    (
        "29. a lane head that shares no history with the base is not turned away for that",
        "  if (!held)\n    return {\n      reprove: `the lane at ${at.slice(0, 12)} shares no history with",
        "  if (false && !held)\n    return {\n      reprove: `the lane at ${at.slice(0, 12)} shares no history with",
        HELD,
    ),
]


def git(*args):
    return subprocess.run(["git", *args], cwd=checkout, capture_output=True, text=True, check=True).stdout


def run(probe):
    env = dict(os.environ)
    env.pop("CLAUDECODE", None)
    done = subprocess.run(
        ["bun", os.path.join(probes, probe[0]), checkout, *probe[1:]], capture_output=True, text=True, env=env
    )
    # The fixtures are cut fresh on every run, so the object names of their commits can differ from
    # run to run and say nothing; the names the probes give (P, M, L1, m1) are kept.
    out = re.sub(r"\b[0-9a-f]{12}\b", "<a commit>", done.stdout + done.stderr)
    return done.returncode, out.splitlines()


if git("status", "--porcelain").strip():
    sys.exit("the checkout is not clean")
print("checkout HEAD:", git("rev-parse", "HEAD").strip())
plain = {}
for probe in (LIVE, SEQUENCE, HELD):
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
            print(line if len(line) <= 900 else line[:900] + " ...")
        beyond_header = [l for l in diff if l[:1] in "+-" and not l.startswith(("+++", "---")) and "blob:" not in l and "working tree changes" not in l]
        print(f"lines that differ, the header's two aside: {len(beyond_header)}")
    finally:
        git("checkout", "--", PIPELINE)

if git("status", "--porcelain").strip():
    sys.exit("the checkout was left modified")
