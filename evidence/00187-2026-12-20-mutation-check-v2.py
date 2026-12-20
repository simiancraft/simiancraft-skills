#!/usr/bin/env python3
"""Mutation check for issue #187, run in a throwaway checkout of the head under proof.

Each mutant deletes or weakens one place in the change. The committed suite (`bun test`, test files
exactly as committed) runs against it. A mutant the suite does not notice is then put to a probe,
where one applies. Sources are restored from HEAD after every mutant.

Run from the directory holding the probe files it names:
    python3 00187-2026-12-20-mutation-check-v2.py <a checkout of the head> <output file>
"""
import os, re, subprocess, sys

ROOT = sys.argv[1]
OUT = sys.argv[2]
LIB = 'skills/fix-github-issue/lib/'
SRC = [LIB + f for f in ('lane.ts', 'pipeline.ts', 'resume.ts', 'stop.ts')]
TESTS = [LIB + 'work-lanes.test.ts', LIB + 'stop.test.ts']
ENV = {k: v for k, v in os.environ.items() if k not in ('CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'AGENT', 'REPL_ID')}
ENV['NO_COLOR'] = '1'

SPAN = '00187-2026-12-20-lock-span-probe.ts'
STOP = '00187-2026-12-20-stop-signal-probe.ts'
CLEANUP = '00187-2026-12-20-cleanup-paths-probe.ts'
WORK, STOPT = TESTS

FIX_UNLOCK = "      // retirement that threw included, since that lane survives too.\n      if (lane && !ctx.dryRun) unlockLane(ctx, lane);\n"
REDRIVE_UNLOCK = "      // On every exit, a retirement that threw included: the lane it left standing is let go.\n      if (lane && !ctx.dryRun) unlockLane(ctx, lane);\n"
RESUME_UNLOCK = "          // On every exit, a retirement that threw included: the lane it left standing is let go.\n          if (!ctx.dryRun) unlockLane(ctx, entry.cwd);\n"

# (name, file, what, old, new, (test file, probe file, pattern) or None)
MUTANTS = [
    # The lock around a fix, a redrive, and a resume.
    ('M1', 'pipeline.ts', 'fixIssue takes no lock',
     "    // Git's lock, under this run's name, from here until the lane is retired or let go below.\n    if (!ctx.dryRun) lockLane(ctx, cwd);\n", "", None),
    ('M2', 'pipeline.ts', 'fixIssue never releases its lock',
     FIX_UNLOCK, FIX_UNLOCK.split('\n')[0] + '\n', None),
    ('M3', 'lane.ts', 'removeLane does not unlock before git worktree remove',
     "    unlockForRemoval(ctx, path);\n    sh(ctx, ['git', 'worktree', 'remove', '--force', path]);", "    sh(ctx, ['git', 'worktree', 'remove', '--force', path]);", None),
    ('M4', 'lane.ts', "a dead run's lock is never judged orphaned",
     "  return deadOnThisHost(run) ? 'orphaned' : 'foreign';", "  return 'foreign';", None),
    ('M5', 'lane.ts', "keepReason refuses any lock, the run's own included",
     "  const foreign = registered.find((w) => lockHolder(ctx, w) === 'foreign');", "  const foreign = registered.find((w) => w.locked);", None),
    ('M6', 'stop.ts', 'the second-signal exit does not release lane locks',
     "        releaseLaneLocks();\n        process.exit(code);", "        process.exit(code);", None),
    ('M7', 'stop.ts', 'the grace-expired exit does not release lane locks',
     "      releaseLaneLocks();\n      await beforeExit();", "      await beforeExit();", (STOPT, STOP, 'PROBE 187 stop')),
    ('M8', 'pipeline.ts', 'redriveIssue takes no lock',
     "      : worktreeAtPullRequest(ctx, issue.number, pull.branch);\n    if (!ctx.dryRun) lockLane(ctx, cwd);\n", "      : worktreeAtPullRequest(ctx, issue.number, pull.branch);\n", (WORK, SPAN, 'PROBE 187 redrive')),
    ('M9', 'resume.ts', 'resumeStranded takes no lock',
     "        if (!ctx.dryRun) lockLane(ctx, entry.cwd);\n", "", (WORK, SPAN, 'PROBE 187 resume')),
    ('M10', 'lane.ts', "the run's own lock is not recognized as its own",
     "  if (run === ctx.runId) return 'own';\n", "", None),
    ('M11', 'lane.ts', 'forgetMissingLane does not unlock before git worktree remove',
     "  unlockForRemoval(ctx, stale.dir, matching);\n", "", None),
    ('M12', 'lane.ts', 'releaseBranch does not unlock before git worktree remove',
     "      unlockForRemoval(ctx, holder.dir, entries);\n", "", None),
    ('M13', 'pipeline.ts', 'redriveIssue never releases its lock',
     REDRIVE_UNLOCK, REDRIVE_UNLOCK.split('\n')[0] + '\n', (WORK, SPAN, 'PROBE 187 redrive')),
    ('M14', 'resume.ts', 'resumeStranded never releases its lock',
     RESUME_UNLOCK, RESUME_UNLOCK.split('\n')[0] + '\n', (WORK, SPAN, 'PROBE 187 resume')),
    # The lock around the three cleanup steps.
    ('M15', 'lane.ts', 'worktreeAtPullRequest takes no lock on a leftover lane',
     "    const taken = lockLane(ctx, dir);\n", "    const taken = false;\n", (WORK, CLEANUP, 'CLEANUP 187 redrive')),
    ('M16', 'lane.ts', 'worktreeAtPullRequest never releases the lock it took',
     "      if (taken) unlockLane(ctx, dir);\n", "", (WORK, CLEANUP, 'CLEANUP 187 redrive')),
    ('M17', 'pipeline.ts', 'preserveLaneWork takes no lock',
     "    taken = lockLane(ctx, cwd);\n", "    taken = false;\n", (WORK, CLEANUP, 'CLEANUP 187 retirement')),
    ('M18', 'pipeline.ts', 'preserveLaneWork never releases the lock it took',
     "    if (taken) unlockLane(ctx, cwd);\n", "", (WORK, CLEANUP, 'CLEANUP 187 retirement')),
    ('M19', 'pipeline.ts', 'preserveLaneWork releases a lock it did not take',
     "    if (taken) unlockLane(ctx, cwd);\n", "    unlockLane(ctx, cwd);\n", None),
    ('M20', 'pipeline.ts', 'preserveLaneWork goes on to publish from a lane it could not lock',
     "    );\n    return false;\n  }\n  try {\n    // Edits nobody committed live only", "    );\n    taken = false;\n  }\n  try {\n    // Edits nobody committed live only", (WORK, CLEANUP, 'CLEANUP 187 retirement')),
    ('M21', 'lane.ts', 'releaseBranch takes no lock before it detaches a dead lane',
     "      const taken = lockLane(ctx, holder.dir);\n", "      const taken = false;\n", (WORK, CLEANUP, 'CLEANUP 187 detach')),
    ('M22', 'lane.ts', 'releaseBranch never releases the lock it took to detach',
     "        if (taken) unlockLane(ctx, holder.dir);\n", "", (WORK, CLEANUP, 'CLEANUP 187 detach')),
    ('M23', 'lane.ts', 'lockLane reports a lock the run already held as newly taken',
     "  if (locked.some((w) => lockHolder(ctx, w) === 'own')) return false;\n", "  if (locked.some((w) => lockHolder(ctx, w) === 'own')) return true;\n", None),
    # The release when a retirement throws.
    ('M24', 'pipeline.ts', 'fixIssue skips the release when its retirement throws',
     "    } finally {\n      // A lane that is kept is a person's from here: the run's lock on it goes on every exit, a\n" + FIX_UNLOCK + "    }\n",
     "    } finally {\n    }\n    if (lane && !ctx.dryRun) unlockLane(ctx, lane);\n", None),
    ('M25', 'pipeline.ts', 'redriveIssue skips the release when its retirement throws',
     "    } finally {\n" + REDRIVE_UNLOCK + "    }\n",
     "    } finally {\n    }\n    if (lane && !ctx.dryRun) unlockLane(ctx, lane);\n", None),
    ('M26', 'resume.ts', 'resumeStranded skips the release when its retirement throws',
     "        } finally {\n" + RESUME_UNLOCK + "        }\n",
     "        } finally {\n        }\n        if (!ctx.dryRun) unlockLane(ctx, entry.cwd);\n", None),
]

def sh(args, **kw):
    return subprocess.run(args, cwd=ROOT, env=ENV, capture_output=True, text=True, **kw)

def restore(paths):
    sh(['git', 'checkout', '-q', 'HEAD', '--'] + paths)

HOST = os.uname().nodename
def tidy(line):
    return line.replace(HOST, '<host>')

head = sh(['git', 'rev-parse', 'HEAD']).stdout.strip()
out = open(OUT, 'w')
def say(line=''):
    out.write(tidy(line) + '\n'); out.flush()

say(f'Mutation check at {head}')
say('Each mutant changes one place in the sources; test files are exactly as committed for the suite run.')
say('"killed" = the committed suite (bun test) fails; "survived" = the committed suite still passes.')
say('A survivor is put to a probe where one applies; the probe is appended to the test file for that run only.')
say()
restore(SRC + TESTS)
base = sh(['bun', 'test'])
tail = [l for l in (base.stdout + base.stderr).splitlines() if re.match(r'^\s*\d+ (pass|fail)$', l)]
say(f'M0  unmutated sources: bun test exit {base.returncode}; {", ".join(t.strip() for t in tail)}')
say()
KEEP = re.compile(r"^(=== (PROBE|CLEANUP)|agent turn|  lock git reports|  a person's git|--- after|driver exit code|LOCK-WHILE-RUNNING|\(no agent turn ran\)|\(a person\)|\(the loop\) .* git (push|checkout|worktree (lock|unlock|remove)) |.* on the remote )")
for name, file, what, old, new, probe in MUTANTS:
    restore(SRC + TESTS)
    path = os.path.join(ROOT, LIB + file)
    text = open(path).read()
    if text.count(old) != 1:
        say(f'{name}  NOT APPLIED: expected exactly one match in {file}, found {text.count(old)}')
        say()
        continue
    open(path, 'w').write(text.replace(old, new))
    diff = sh(['git', 'diff', '--stat', '--', LIB + file]).stdout.strip().splitlines()[-1].strip()
    run = sh(['bun', 'test'])
    lines = (run.stdout + run.stderr).splitlines()
    tail = [l.strip() for l in lines if re.match(r'^\s*\d+ (pass|fail)$', l)]
    failed = sorted(set(re.sub(r' \[[0-9.]+ms\]$', '', l) for l in lines if l.startswith('(fail)')))
    verdict = 'killed' if run.returncode != 0 else 'survived'
    say(f'{name}  {file}: {what}  ({diff})')
    say(f'    committed suite: bun test exit {run.returncode}; {", ".join(tail)}  => {verdict}')
    for l in failed:
        say(f'    {l}')
    if verdict == 'survived' and probe:
        test, source, pattern = probe
        with open(os.path.join(ROOT, test), 'a') as f:
            f.write(open(source).read())
        p = sh(['bun', 'test', test, '-t', pattern])
        say(f'    probe ({source}, -t "{pattern}") against this mutant:')
        for l in (p.stdout + p.stderr).splitlines():
            if KEEP.match(l):
                say(f'      {l}')
    elif verdict == 'survived':
        say('    no probe applies to this mutant')
    say()
restore(SRC + TESTS)
say('Sources and test files restored from HEAD: ' + (sh(['git', 'status', '--porcelain']).stdout.strip() or 'working tree clean'))
out.close()
