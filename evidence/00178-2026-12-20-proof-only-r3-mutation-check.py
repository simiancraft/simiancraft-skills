#!/usr/bin/env python3
"""Mutation check for the proof-only route.

Run from the root of a clean checkout of the commit under proof, with dependencies installed:
    python3 -I <this file> [<probes patch>]
Each mutant is one exact-text edit to one file. The two focused test commands are run against it,
and the file is restored with `git checkout`. A mutant is killed when a test fails.

With a probes patch named, every mutant the committed tests leave alive is run a second time with
the patch applied, against the probes it adds, and the patch is taken out again afterwards.
"""
import os
import re
import subprocess
import sys

PIPELINE = "skills/fix-github-issue/lib/pipeline.ts"
CODE = "skills/code-github-issue/lib/code.ts"
PROVE = "skills/prove-github-issue/lib/prove.ts"
MACHINE = "skills/burn-down-github-issues/lib/machine.ts"
CONFIRM = "skills/fix-github-issue/prompts/confirm-proof.md"
TESTS = "skills/fix-github-issue/lib/work-lanes.test.ts"

COMMANDS = [
    ["bun", "test", TESTS, "-t", "proof-only issue"],
    ["bun", "test", "skills/burn-down-github-issues/lib/scenarios.test.ts", "-t", "proof-only"],
]
PROBES = [["bun", "test", TESTS, "-t", "probe: proof-only"]]

MUTANTS = [
    # The route, as first written.
    ("M01 the coder's proof-only is not routed to the prover", PIPELINE,
     "      if (c.verdict === 'proof-only')\n        return proveWithoutChange(ctx, issue, cwd, c.handoff ?? '', base);\n", ""),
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
    # The guards on the lane and the pinned commit.
    ("M15 the lane is not checked before the prover is started", PIPELINE,
     "  const moved = ctx.dryRun ? null : movedFromBase(ctx, cwd, base);", "  const moved = null;"),
    ("M16 `proved` is believed whatever commit it names", PROVE,
     "      if (result.sha !== head)\n        return fail(\n          issue.number,\n          `proved ${String(result.sha).slice(0, 12)}, but the base",
     "      if (false)\n        return fail(\n          issue.number,\n          `proved ${String(result.sha).slice(0, 12)}, but the base"),
    ("M17 the lane is not checked after the prover's turn", PROVE,
     "      const moved = movedFromBase(ctx, cwd, head);", "      const moved = null;"),
    ("M18 a lane at another commit counts as unchanged", PROVE,
     "  if (head !== base) return", "  if (false) return"),
    ("M19 a lane on a branch counts as unchanged", PROVE,
     "  if (branch !== 'HEAD') return", "  if (false) return"),
    ("M20 a lane with tracked files changed counts as unchanged", PROVE,
     "  if (changed.length > 0)", "  if (false)"),
    ("M21 the commit is pinned after the coder's turn, not before it", PIPELINE,
     "        return proveWithoutChange(ctx, issue, cwd, c.handoff ?? '', base);",
     "        return proveWithoutChange(ctx, issue, cwd, c.handoff ?? '', sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd));"),
    ("M22 a staged change to a tracked file is not seen (only unstaged ones are)", PROVE,
     "['git', 'diff', '--name-only', 'HEAD']", "['git', 'diff', '--name-only']"),
    ("M23 a retried coder turn keeps the pin taken before the lane was reset", PIPELINE,
     "              if (first)\n                base = sh(\n                  ctx,\n                  ['git', 'rev-parse', `${ctx.project.remote}/${ctx.project.baseBranch}`],\n                  cwd,\n                );\n",
     ""),
    # The state machine and the confirmer's read.
    ("M24 the machine sends a failed prover turn straight to the dead-letter queue", MACHINE,
     "settled the same way, by the phase.\n                AGENT_FAILED: [\n                  {\n                    target: 'ticket.ready.ready',\n                    guard: 'attemptsUnderCap and noOpenPr',\n                    actions: ['countAttempt', 'releaseClaim', 'removeWorktree'],\n                  },\n",
     "settled the same way, by the phase.\n                AGENT_FAILED: [\n"),
    ("M25 the confirmer is told to read receipts with `gh api -R`", CONFIRM,
     "   from GitHub at the commit the proof pins, with\n   `gh api \"repos/{{REPO}}/contents/<path>?ref=<sha>\" -H \"Accept: application/vnd.github.raw+json\"`\n   (`gh api` takes no `-R`: the repository is in the endpoint, which is quoted because of the `?`),\n   or from the main checkout with `git -C {{MAIN_CHECKOUT}} show <sha>:<path>` after confirming the\n",
     "   with `gh api -R {{REPO}}` or `git -C {{MAIN_CHECKOUT}} show <sha>:<path>` after confirming the\n"),
]

env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}


def run_tests(commands):
    passed = failed = 0
    names = []
    crashed = False
    for command in commands:
        out = subprocess.run(command, env=env, capture_output=True, text=True)
        text = out.stdout + out.stderr
        p = re.search(r"^\s*(\d+) pass$", text, re.M)
        f = re.search(r"^\s*(\d+) fail$", text, re.M)
        if p is None or f is None:
            crashed = crashed or out.returncode != 0
        passed += int(p.group(1)) if p else 0
        failed += int(f.group(1)) if f else 0
        names += [line[len("(fail) "):].split(" > ")[-1] for line in text.splitlines() if line.startswith("(fail) ")]
    return passed, failed, [re.sub(r" \[[0-9.]+ms\]$", "", n) for n in names], crashed


def mutate(title, path, old, new, commands):
    source = open(path).read()
    if source.count(old) != 1:
        sys.exit(f"{title}: the text to mutate occurs {source.count(old)} times in {path}, expected 1")
    open(path, "w").write(source.replace(old, new))
    try:
        return run_tests(commands)
    finally:
        open(path, "w").write(source)


def report(title, path, result):
    p, f, names, crashed = result
    killed = f > 0 or crashed
    print(f"\n{'KILLED  ' if killed else 'SURVIVED'} {title}  [{path}]")
    print(f"  {p} pass, {f} fail" + (" (a test file did not report)" if crashed else ""))
    for name in names:
        print(f"  failed: {name}")
    return killed


def clean():
    return subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True).stdout == ""


head = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
print(f"commit under proof: {head}")
if not clean():
    sys.exit("refusing to run: tracked files are modified")
p, f, names, crashed = run_tests(COMMANDS)
print(f"unmutated, the committed tests: {p} pass, {f} fail")
if f or crashed or p == 0:
    sys.exit("refusing to run: the unmutated tests are not green")

print("\n== Each mutant against the committed tests ==")
survivors = [m for m in MUTANTS if not report(m[0], m[1], mutate(*m, COMMANDS))]
print(f"\n{len(MUTANTS) - len(survivors)} of {len(MUTANTS)} mutants killed by the committed tests; {len(survivors)} survived")
if not clean():
    sys.exit("a file was not restored")

if survivors and len(sys.argv) > 1:
    patch = os.path.abspath(sys.argv[1])
    print("\n== Each survivor against the probes (the probes patch applied; not part of the change) ==")
    subprocess.run(["git", "apply", patch], check=True)
    try:
        p, f, names, crashed = run_tests(PROBES)
        print(f"unmutated, the probes: {p} pass, {f} fail")
        if f or crashed or p == 0:
            sys.exit("refusing to go on: the unmutated probes are not green")
        alive = [m for m in survivors if not report(m[0], m[1], mutate(*m, PROBES))]
    finally:
        subprocess.run(["git", "apply", "-R", patch], check=True)
    print(f"\n{len(survivors) - len(alive)} of {len(survivors)} survivors killed by the probes; {len(alive)} survived both")
    if not clean():
        sys.exit("the probes patch was not taken out")
