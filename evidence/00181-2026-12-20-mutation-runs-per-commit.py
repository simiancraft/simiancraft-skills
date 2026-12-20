#!/usr/bin/env python3
"""
Mutation runs for issue #181: does a test notice when one piece of the change is taken out?

    python3 00181-2026-12-20-mutation-runs-per-commit.py <checkout>

The checkout must be clean. Each mutation replaces one exact string in one source file, runs the
three test files the change touches, records which tests fail, and restores the file with
`git checkout`. A mutation whose string is not found exactly once stops the run. A test run that does
not finish within LIMIT seconds is stopped and reported as such.

Mutations 1 to 7 and 20 to 25 are those of 00181-2026-12-20-mutation-runs.py (there 1 to 7 and 12 to
17), unchanged. 8 to 19 are written for the per-commit judgement: the walk down the lane's first
parents and the loop over each catch-up.
"""
import os
import subprocess
import sys
import functools

print = functools.partial(print, flush=True)

checkout = os.path.abspath(sys.argv[1])
PIPELINE = "skills/fix-github-issue/lib/pipeline.ts"
RESUME = "skills/fix-github-issue/lib/resume.ts"
LIMIT = 15
TESTS = [
    "skills/fix-github-issue/lib/review-freshness.test.ts",
    "skills/fix-github-issue/lib/resume.test.ts",
    "skills/burn-down-github-issues/lib/pressure.test.ts",
]

MUTATIONS = [
    (
        "resumed lanes are never judged before the review",
        PIPELINE,
        "    const since = unjudged ? caughtUpSinceProof(ctx, cwd, provedAt) : null;\n",
        "    const since = null as CaughtUp | { reprove: string } | null;\n",
    ),
    (
        "strandedVerdict drops the recorded head",
        RESUME,
        "          provedSha: typeof proof.sha === 'string' ? proof.sha : undefined,\n",
        "",
    ),
    (
        "resumeStranded hands over no recorded head",
        RESUME,
        "          entry.result.provedSha,\n          true,\n",
        "          undefined,\n          true,\n",
    ),
    (
        "resumeStranded does not mark the lane as resumed",
        RESUME,
        "          entry.result.provedSha,\n          true,\n",
        "          entry.result.provedSha,\n",
    ),
    (
        "any non-empty string is accepted as a recorded head",
        PIPELINE,
        "  if (typeof provedSha !== 'string' || !/^[0-9a-f]{40,64}$/.test(provedSha))\n",
        "  if (typeof provedSha !== 'string' || provedSha === '')\n",
    ),
    (
        "a lane at the recorded head is judged like any other",
        PIPELINE,
        "  if (provedSha === head) return null;\n",
        "",
    ),
    (
        "the recorded head need not be beneath the lane's head",
        PIPELINE,
        "  if (probeGit(cwd, ['merge-base', '--is-ancestor', provedSha, head]) === null)\n",
        "  if (false)\n",
    ),
    (
        "the whole fetched base is judged, not only the base the lane holds",
        PIPELINE,
        "  const held = probeGit(cwd, ['merge-base', head, baseTip]);\n",
        "  const held = baseTip;\n",
    ),
    (
        "a commit with more than two parents can be a catch-up",
        PIPELINE,
        "    if (!first || !second || more.length > 0)\n",
        "    if (!first || !second)\n",
    ),
    (
        "a commit with one parent is not turned away as an ordinary commit",
        PIPELINE,
        "    if (!first || !second || more.length > 0)\n",
        "    if (!first || more.length > 0)\n",
    ),
    (
        "the proved head need not be beneath the merge's first parent",
        PIPELINE,
        "    if (probeGit(cwd, ['merge-base', '--is-ancestor', provedSha, first]) === null)\n",
        "    if (false)\n",
    ),
    (
        "what was merged in need not be a commit of the base",
        PIPELINE,
        "    if (probeGit(cwd, ['merge-base', '--is-ancestor', second, baseTip]) === null)\n",
        "    if (false)\n",
    ),
    (
        "a merge may carry edits of its own, so long as git can merge its parents",
        PIPELINE,
        "    if (merged === null || merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))\n",
        "    if (merged === null)\n",
    ),
    (
        "a merge git cannot make by itself (a conflict) is not turned away for that",
        PIPELINE,
        "    if (merged === null || merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))\n",
        "    if (merged !== null && merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))\n",
    ),
    (
        "the branch's patch id is not compared across a catch-up",
        PIPELINE,
        "    if (contributed === '' || contributed !== netChangeId(cwd, second, at))\n",
        "    if (contributed === '')\n",
    ),
    (
        "only the first catch-up's movement is judged: the net movement since the proved head",
        PIPELINE,
        "  for (const start of starts) {\n",
        "  for (const start of starts.slice(0, 1)) {\n",
    ),
    (
        "only the last catch-up's movement is judged",
        PIPELINE,
        "  for (const start of starts) {\n",
        "  for (const start of starts.slice(-1)) {\n",
    ),
    (
        "a catch-up that removed a file can still be judged clean",
        PIPELINE,
        "    if (removed)\n      return {\n",
        "    if (false && removed)\n      return {\n",
    ),
    (
        "overlap with the import closure does not ask for a reproof",
        PIPELINE,
        "    if (overlap.length > 0)\n      return {\n        reprove: `the base merged in since the proved head reached",
        "    if (false && overlap.length > 0)\n      return {\n        reprove: `the base merged in since the proved head reached",
    ),
    (
        "a resumed lane is judged again on every pass",
        PIPELINE,
        "    const since = unjudged ? caughtUpSinceProof(ctx, cwd, provedAt) : null;\n    unjudged = false;\n",
        "    const since = unjudged ? caughtUpSinceProof(ctx, cwd, provedAt) : null;\n",
    ),
    (
        "this run catches up before a reproof it already owes",
        PIPELINE,
        "      lost !== null\n        ? null\n        : (caughtAtLanding ??\n          (await catchUp(ctx, issue, cwd, proofHead, say, 'before the review')));\n",
        "      caughtAtLanding ?? (await catchUp(ctx, issue, cwd, proofHead, say, 'before the review'));\n",
    ),
    (
        "the dead run's clean catch-up is not chained with this run's",
        PIPELINE,
        "      kept && fresh ? { ...fresh, before: kept.before } : (fresh ?? kept);\n",
        "      fresh ?? kept;\n",
    ),
    (
        "a resumed lane's reproof is sent as a base-movement reproof",
        PIPELINE,
        "        stale !== null,\n      );\n",
        "        true,\n      );\n",
    ),
    (
        "a resumed lane's reproof counts against the base-refresh cap",
        PIPELINE,
        "      if (stale) refreshes += 1;\n",
        "      refreshes += 1;\n",
    ),
    (
        "a reacquired proof does not move the card back to review",
        PIPELINE,
        "      if (lost !== null) reacquired = true;\n",
        "",
    ),
]


def git(*args):
    return subprocess.run(["git", *args], cwd=checkout, capture_output=True, text=True, check=True).stdout


def run_tests():
    env = dict(os.environ)
    env["CLAUDECODE"] = ""
    try:
        done = subprocess.run(
            ["bun", "test", *TESTS], cwd=checkout, capture_output=True, text=True, env=env, timeout=LIMIT
        )
    except subprocess.TimeoutExpired:
        # A mutation that makes the review loop spin never yields to the test runner's own timer.
        return None, [], [], [f"the run did not finish and was stopped after {LIMIT} s (unmodified, it takes about 2 s)"]
    out = done.stdout + done.stderr
    fails = sorted({line for line in out.splitlines() if line.startswith("(fail)")})
    tally = [line.strip() for line in out.splitlines() if line.strip().endswith((" pass", " fail"))]
    errors = [line for line in out.splitlines() if "Unhandled error" in line or line.startswith("SyntaxError")]
    return done.returncode, fails, tally, errors


if git("status", "--porcelain").strip():
    sys.exit("the checkout is not clean")
print("checkout HEAD:", git("rev-parse", "HEAD").strip())
print("command per mutation: CLAUDECODE= bun test " + " ".join(TESTS))
code, fails, tally, errors = run_tests()
print(f"\n## 0. unmodified\nexit code: {code}; {'; '.join(tally)}")

survivors = []
for number, (title, path, old, new) in enumerate(MUTATIONS, 1):
    full = os.path.join(checkout, path)
    source = open(full).read()
    if source.count(old) != 1:
        sys.exit(f"mutation {number} ({title}): its string occurs {source.count(old)} times in {path}")
    open(full, "w").write(source.replace(old, new))
    try:
        print(f"\n## {number}. {title}")
        print(git("diff", "--unified=0", "--", path).split("\n", 4)[4].rstrip())
        code, fails, tally, errors = run_tests()
        print(f"exit code: {code}; {'; '.join(tally)}")
        for line in errors:
            print(line)
        for line in fails:
            print(line)
        if code == 0:
            survivors.append(f"{number}. {title}")
            print("NO TEST FAILED")
    finally:
        git("checkout", "--", path)

print(f"\nmutations: {len(MUTATIONS)}; noticed by a test: {len(MUTATIONS) - len(survivors)}; not noticed: {len(survivors)}")
for line in survivors:
    print("  " + line)
if git("status", "--porcelain").strip():
    sys.exit("the checkout was left modified")
