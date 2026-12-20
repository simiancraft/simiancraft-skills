#!/usr/bin/env python3
"""Mutation check for the proof-only route.

Run from the root of a clean checkout of the commit under proof, with dependencies installed:
    python3 -I <this file>
Each mutant is one exact-text edit to one library file. The two focused test commands are run
against it, and the file is restored with `git checkout`. A mutant is killed when a test fails.
"""
import os
import re
import subprocess
import sys

PIPELINE = "skills/fix-github-issue/lib/pipeline.ts"
CODE = "skills/code-github-issue/lib/code.ts"
PROVE = "skills/prove-github-issue/lib/prove.ts"
MACHINE = "skills/burn-down-github-issues/lib/machine.ts"

COMMANDS = [
    ["bun", "test", "skills/fix-github-issue/lib/work-lanes.test.ts", "-t", "proof-only issue"],
    ["bun", "test", "skills/burn-down-github-issues/lib/scenarios.test.ts", "-t", "proof-only"],
]

MUTANTS = [
    ("M01 the coder's proof-only is not routed to the prover", PIPELINE,
     "      if (c.verdict === 'proof-only') return proveWithoutChange(ctx, issue, cwd, c.handoff ?? '');\n", ""),
    ("M02 `proved` is not settled as a close", PIPELINE,
     "    case 'obsolete':\n    // A proof-only issue's proof closes it the way a receipt does: confirmed, gated, then closed.\n    case 'proved': {",
     "    case 'obsolete': {"),
    ("M03 `unprovable` is passed through instead of held as needs-human", PIPELINE,
     "  if (p.verdict === 'unprovable')\n    return {\n      issue: issue.number,\n      verdict: 'needs-human',",
     "  if (p.verdict === 'unprovable')\n    return {\n      issue: issue.number,\n      verdict: 'failed',"),
    ("M04 the proof is confirmed with the spike-answer prompt", PIPELINE,
     "renderPrompt(ctx, 'confirm-proof.md', { ...about, PROOF: result.closeComment ?? '' })",
     "renderPrompt(ctx, 'confirm-answer.md', { ...about, ANSWER: result.closeComment ?? '' })"),
    ("M05 the prover's proof is dropped before the close", PIPELINE,
     "      reason: p.reason,\n      closeComment: p.closeComment,\n", "      reason: p.reason,\n"),
    ("M06 the card is not moved to Proving", PIPELINE,
     "  move(ctx, issue, 'D2', 'proof-only: nothing to code; proving on a fresh seat');\n", ""),
    ("M07 the prover's hold loses its reason", PIPELINE,
     "  return { issue: issue.number, verdict: p.verdict, reason: p.reason };\n}\n\n/** The branch a lane holds;",
     "  return { issue: issue.number, verdict: p.verdict, reason: '' };\n}\n\n/** The branch a lane holds;"),
    ("M08 proof-only is believed on a brief that continues a branch", CODE,
     "    if (brief.kind !== 'first')", "    if (false)"),
    ("M09 proof-only is believed without a hand-off", CODE,
     "    if (typeof result.handoff !== 'string' || result.handoff.trim() === '')", "    if (false)"),
    ("M10 `proved` is believed without the proof to post", PROVE,
     "    if (typeof result.closeComment !== 'string' || result.closeComment.trim() === '')", "    if (false)"),
    ("M11 a pull request and branch the prover names are kept", PROVE,
     "    result.pr = undefined;\n    result.branch = undefined;\n", ""),
    ("M12 the proof-only brief gets the ordinary prover prompt and checks", PROVE,
     "  const proofOnly = brief.kind === 'proof-only';", "  const proofOnly = false;"),
    ("M13 the machine has no PROOF_ONLY event on Coding", MACHINE,
     "                PROOF_ONLY: { target: 'ticket.work.proving', actions: ['runProver'] },\n", ""),
    ("M14 PROOF_ONLY announces a coded push", MACHINE,
     "PROOF_ONLY: { target: 'ticket.work.proving', actions: ['runProver'] }",
     "PROOF_ONLY: { target: 'ticket.work.proving', actions: ['announceCoded', 'runProver'] }"),
]

env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}


def run_tests():
    passed = failed = 0
    names = []
    crashed = False
    for command in COMMANDS:
        out = subprocess.run(command, env=env, capture_output=True, text=True)
        text = out.stdout + out.stderr
        p = re.search(r"^\s*(\d+) pass$", text, re.M)
        f = re.search(r"^\s*(\d+) fail$", text, re.M)
        if p is None or f is None:
            crashed = crashed or out.returncode != 0
        passed += int(p.group(1)) if p else 0
        failed += int(f.group(1)) if f else 0
        names += [line[len("(fail) "):].split(" > ")[-1] for line in text.splitlines() if line.startswith("(fail) ")]
    return passed, failed, names, crashed


head = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True).stdout
print(f"commit under proof: {head}")
if dirty:
    sys.exit("refusing to run: tracked files are modified")
p, f, names, crashed = run_tests()
print(f"unmutated: {p} pass, {f} fail")
if f or crashed or p == 0:
    sys.exit("refusing to run: the unmutated tests are not green")

survivors = 0
for title, path, old, new in MUTANTS:
    source = open(path).read()
    if source.count(old) != 1:
        sys.exit(f"{title}: the text to mutate occurs {source.count(old)} times in {path}, expected 1")
    open(path, "w").write(source.replace(old, new))
    try:
        p, f, names, crashed = run_tests()
    finally:
        subprocess.run(["git", "checkout", "-q", "--", path], check=True)
    killed = f > 0 or crashed
    survivors += 0 if killed else 1
    print(f"\n{'KILLED  ' if killed else 'SURVIVED'} {title}  [{path}]")
    print(f"  {p} pass, {f} fail" + (" (a test file did not report)" if crashed else ""))
    for name in names:
        print(f"  failed: {name}")

print(f"\n{len(MUTANTS) - survivors} of {len(MUTANTS)} mutants killed; {survivors} survived")
