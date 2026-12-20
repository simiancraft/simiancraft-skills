#!/usr/bin/env python3
"""Mutation check for issue #187, run in a throwaway checkout of the head under proof.

Each mutant deletes or weakens one piece of the change. The committed suite (`bun test`, test files
exactly as committed) runs against it; a mutant the suite does not notice is then put to the
prover-side probes. Sources are restored from HEAD after every mutant.
"""
import os, re, subprocess, sys

ROOT = sys.argv[1]
OUT = sys.argv[2]
LIB = 'skills/fix-github-issue/lib/'
SRC = [LIB + f for f in ('lane.ts', 'pipeline.ts', 'resume.ts', 'stop.ts')]
TESTS = [LIB + 'work-lanes.test.ts', LIB + 'stop.test.ts']
ENV = {k: v for k, v in os.environ.items() if k not in ('CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'AGENT', 'REPL_ID')}
ENV['NO_COLOR'] = '1'

MUTANTS = [
    ('M1', 'pipeline.ts', 'fixIssue takes no lock',
     "    // Git's lock, under this run's name, from here until the lane is retired or let go below.\n    if (!ctx.dryRun) lockLane(ctx, cwd);\n", "", None),
    ('M2', 'pipeline.ts', 'fixIssue does not release its lock at the end',
     "    // A lane that is kept is a person's from here: the run's lock on it goes on every exit.\n    if (lane && !ctx.dryRun) unlockLane(ctx, lane);\n", "", None),
    ('M3', 'lane.ts', 'removeLane does not unlock before git worktree remove',
     "    unlockForRemoval(ctx, path);\n    sh(ctx, ['git', 'worktree', 'remove', '--force', path]);", "    sh(ctx, ['git', 'worktree', 'remove', '--force', path]);", None),
    ('M4', 'lane.ts', "a dead run's lock is never judged orphaned",
     "  return deadOnThisHost(run) ? 'orphaned' : 'foreign';", "  return 'foreign';", None),
    ('M5', 'lane.ts', 'keepReason refuses any lock, the run\'s own included',
     "  const foreign = registered.find((w) => lockHolder(ctx, w) === 'foreign');", "  const foreign = registered.find((w) => w.locked);", None),
    ('M6', 'stop.ts', 'the second-signal exit does not release lane locks',
     "        releaseLaneLocks();\n        process.exit(code);", "        process.exit(code);", None),
    ('M7', 'stop.ts', 'the grace-expired exit does not release lane locks',
     "      releaseLaneLocks();\n      await beforeExit();", "      await beforeExit();", ('stop.test.ts', 'PROBE 187 stop')),
    ('M8', 'pipeline.ts', 'redriveIssue takes no lock',
     "      : worktreeAtPullRequest(ctx, issue.number, pull.branch);\n    if (!ctx.dryRun) lockLane(ctx, cwd);\n", "      : worktreeAtPullRequest(ctx, issue.number, pull.branch);\n", ('work-lanes.test.ts', 'PROBE 187 redrive')),
    ('M9', 'resume.ts', 'resumeStranded takes no lock',
     "        if (!ctx.dryRun) lockLane(ctx, entry.cwd);\n", "", ('work-lanes.test.ts', 'PROBE 187 resume')),
    ('M10', 'lane.ts', "the run's own lock is not recognized as its own",
     "  if (run === ctx.runId) return 'own';\n", "", None),
    ('M11', 'lane.ts', 'forgetMissingLane does not unlock before git worktree remove',
     "  unlockForRemoval(ctx, stale.dir, matching);\n", "", None),
    ('M12', 'lane.ts', 'releaseBranch does not unlock before git worktree remove',
     "      unlockForRemoval(ctx, holder.dir, entries);\n", "", None),
    ('M13', 'pipeline.ts', 'redriveIssue does not release its lock at the end',
     "    if (!ctx.dryRun && !keepLane) retireLane(ctx, issue.number, say);\n    if (lane && !ctx.dryRun) unlockLane(ctx, lane);\n  }\n}\n", "    if (!ctx.dryRun && !keepLane) retireLane(ctx, issue.number, say);\n  }\n}\n", ('work-lanes.test.ts', 'PROBE 187 redrive')),
    ('M14', 'resume.ts', 'resumeStranded does not release its lock at the end',
     "        if (!ctx.dryRun) unlockLane(ctx, entry.cwd);\n", "", ('work-lanes.test.ts', 'PROBE 187 resume')),
]

def sh(args, **kw):
    return subprocess.run(args, cwd=ROOT, env=ENV, capture_output=True, text=True, **kw)

def restore(paths):
    sh(['git', 'checkout', '-q', 'HEAD', '--'] + paths)

def append_probes():
    for test, probe in ((TESTS[0], '00187-2026-12-20-lock-span-probe.ts'), (TESTS[1], '00187-2026-12-20-stop-signal-probe.ts')):
        with open(os.path.join(ROOT, test), 'a') as f:
            f.write(open(probe).read())

head = sh(['git', 'rev-parse', 'HEAD']).stdout.strip()
out = open(OUT, 'w')
def say(line=''):
    out.write(line + '\n'); out.flush()

say(f'Mutation check at {head}')
say('Each mutant changes one place in the sources; test files are exactly as committed for the suite run.')
say('"killed" = the committed suite (bun test) fails; "survived" = the committed suite still passes.')
say()
restore(SRC + TESTS)
base = sh(['bun', 'test'])
tail = [l for l in (base.stdout + base.stderr).splitlines() if re.match(r'^\s*\d+ (pass|fail)$', l)]
say(f'M0  unmutated sources: bun test exit {base.returncode}; {", ".join(t.strip() for t in tail)}')
say()
for name, file, what, old, new, probe in MUTANTS:
    restore(SRC + TESTS)
    path = os.path.join(ROOT, LIB + file)
    text = open(path).read()
    if text.count(old) != 1:
        say(f'{name}  NOT APPLIED: expected exactly one match in {file}, found {text.count(old)}')
        continue
    open(path, 'w').write(text.replace(old, new))
    diff = sh(['git', 'diff', '--stat', '--', LIB + file]).stdout.strip().splitlines()[-1].strip()
    run = sh(['bun', 'test'])
    lines = (run.stdout + run.stderr).splitlines()
    tail = [l.strip() for l in lines if re.match(r'^\s*\d+ (pass|fail)$', l)]
    failed = [l for l in lines if l.startswith('(fail)')]
    verdict = 'killed' if run.returncode != 0 else 'survived'
    say(f'{name}  {file}: {what}  ({diff})')
    say(f'    committed suite: bun test exit {run.returncode}; {", ".join(tail)}  => {verdict}')
    for l in failed:
        say(f'    {l}')
    if probe:
        append_probes()
        test, pattern = probe
        p = sh(['bun', 'test', LIB + test, '-t', pattern])
        keep = [l for l in (p.stdout + p.stderr).splitlines()
                if re.match(r'^(=== PROBE|agent turn|  lock git reports|  a person\'s git|--- after|driver exit code|LOCK-WHILE-RUNNING|\(no agent turn ran\))', l)]
        say(f'    prover-side probe ({pattern}) against this mutant:')
        for l in keep:
            say(f'      {l}')
    say()
restore(SRC + TESTS)
say('Sources and test files restored from HEAD: ' + (sh(['git', 'status', '--porcelain']).stdout.strip() or 'working tree clean'))
out.close()
