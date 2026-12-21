#!/usr/bin/env python3
"""
Mutation check for issue 279. Run from the root of a clean checkout of simiancraft-skills:

    python3 mutate-v3.py

Each mutant removes one part of the change in skills/fix-github-issue/lib/agent.ts, runs the two
test files the change touches, prints the tests that failed, and restores the file with
`git checkout`. A mutant no test fails for is printed as SURVIVED.

Version 2, for the head 3829ea5: M1, M2, and M4 to M8 are the mutants of mutate.py unchanged. M3
has the same meaning, written against the new text (the call moved). M9 to M16 are new and each
removes one part of the revision.

Version 3, for the head 306a580: M1 to M5 and M7 to M16 are the mutants of mutate-v2.py unchanged.
M6 has the same meaning, written against the new text (leftRunning now calls scopePopulated). M17
to M20 are new and each changes one part of scopePopulated. M18 is not a removal: it forces the
path taken where the cgroup's own count cannot be read, so "SURVIVED" there means the tests pass
on that path too.
"""
import os, re, subprocess, sys

FILE = 'skills/fix-github-issue/lib/agent.ts'
TESTS = ['skills/fix-github-issue/lib/agent.timeout.test.ts', 'skills/fix-github-issue/lib/stopping.test.ts']
GROUP_ONLY = "try {\n      process.kill(-proc.pid, 'SIGKILL');\n    } catch {\n      // no group\n    }"

MUTANTS = [
  ('M1', 'runAgentOnce gives the agent no scope',
   "  const scope = scopeAvailable() ? scopeUnit(issue, role) : undefined;\n",
   "  const scope: string | undefined = undefined;\n"),
  ('M2', 'systemd-run is not told --expand-environment=no',
   "['--user', '--scope', '--quiet', '--collect', '--expand-environment=no']",
   "['--user', '--scope', '--quiet', '--collect']"),
  ('M3', 'runAgentOnce does not call stopLeftovers after the agent exits',
   "proc.exited.then(() => stopLeftovers(proc));", "proc.exited.then(() => undefined);"),
  ('M4', 'signalStarted signals the process group and not the scope',
   "  if (proc.scope) signalScope(proc.scope, sig);\n", ""),
  ('M5', 'killAgent signals the process group and not the scope',
   "    signalStarted(proc, sig);\n",
   "    try {\n      process.kill(-proc.pid, sig);\n    } catch {\n      // no such group\n    }\n"),
  ('M6', 'leftRunning looks at the process group and never at the scope',
   "  return proc.scope ? scopePopulated(proc.scope) : false;\n", "  return false;\n"),
  ('M7', 'stopLeftovers sends SIGTERM and never SIGKILL',
   "  signalStarted(proc, 'SIGKILL');\n  for (let checks", "  for (let checks"),
  ('M8', 'shutdownAgents escalates with SIGKILL to the process group and not the scope',
   "    signalStarted(proc, 'SIGKILL');\n", "    " + GROUP_ONLY + "\n"),
  ('M9', 'stopLeftovers starts when both output pipes have closed, not on the exit',
   "  const leftovers = proc.exited.then(() => stopLeftovers(proc));\n", "",
   "  await leftovers;\n", "  await stopLeftovers(proc);\n"),
  ('M10', 'shutdownAgents waits for the exit of the process it started and for nothing that process left',
   "    left = left.filter((proc) => !exited.has(proc) || leftRunning(proc));\n",
   "    left = left.filter((proc) => !exited.has(proc));\n"),
  ('M11', 'a scope is not bound to the service that owns the driver',
   "  return owner ? [...SCOPE_FLAGS, `--property=BindsTo=${owner.service}`] : SCOPE_FLAGS;\n",
   "  return owner ? SCOPE_FLAGS : SCOPE_FLAGS;\n"),
  ('M12', "scopeAvailable does not refuse a driver in another manager's service",
   "  if (owner && !owner.ours) return false;\n", ""),
  ('M13', 'shutdownAgents always reports no survivor',
   "  return left.length;\n", "  return 0;\n"),
  ('M14', 'shutdownAgents does not ask again after SIGKILL before it counts',
   "  for (let checks = 0; checks < 36 && stillLeft().length > 0; checks++) await Bun.sleep(50);\n", ""),
  ('M15', 'a child driver that has exited keeps the long grace for what it left',
   "    proc.ownDriver && !exited.has(proc) ? Math.max(graceMs, DRIVER_GRACE_MS) : graceMs;\n",
   "    proc.ownDriver ? Math.max(graceMs, DRIVER_GRACE_MS) : graceMs;\n"),
  ('M16', "owningService calls every service this user's manager's own",
   "ours: path.slice(0, at).includes(`user@${uid}.service`) };", "ours: true };"),
  ('M17', 'scopePopulated answers as `systemctl is-active` did: the cgroup is not read, and only a unit that is `active` holds a process',
   "  if (cgroup) {\n", "  if (cgroup === 'never read') {\n",
   "  return state !== '' && state !== 'inactive' && state !== 'failed';\n", "  return state === 'active';\n"),
  ('M18', 'scopePopulated never reads the cgroup; the unit state alone decides, as where the count cannot be read',
   "  if (cgroup) {\n", "  if (cgroup === 'never read') {\n"),
  ('M19', 'where the cgroup cannot be read, the scope is taken to be empty whatever the unit state',
   "  return state !== '' && state !== 'inactive' && state !== 'failed';\n", "  return false;\n"),
  ('M20', 'a `systemctl show` that fails counts the scope as holding a process',
   "  if (shown.exitCode !== 0) return false;\n", "  if (shown.exitCode !== 0) return true;\n"),
]

env = {k: v for k, v in os.environ.items() if k not in ('CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT')}
env['NO_COLOR'] = '1'

def sh(*argv):
    try:
        return subprocess.run(argv, capture_output=True, text=True, env=env, timeout=900)
    except subprocess.TimeoutExpired as e:
        return subprocess.CompletedProcess(argv, 124, (e.stdout or b'').decode() if isinstance(e.stdout, bytes) else (e.stdout or ''), 'timed out after 900 s')

head = sh('git', 'rev-parse', 'HEAD').stdout.strip()
print(f'mutation check at {head}')
if sh('git', 'status', '--porcelain', '--', FILE).stdout.strip():
    sys.exit(f'{FILE} is not clean')
original = open(FILE).read()
print(f'tests run for each mutant: bun test {" ".join(TESTS)}\n')

def run_tests():
    out = sh('bun', 'test', *TESTS)
    text = out.stdout + out.stderr
    fails = []
    for line in text.splitlines():
        m = re.match(r'\(fail\) (.*?)( \[[0-9.]+m?s\])?$', line.strip())
        if m and m.group(1) not in fails:
            fails.append(m.group(1))
    totals = ', '.join(re.findall(r'^\s*(\d+ (?:pass|fail|skip))\s*$', text, re.M))
    return out.returncode, fails, totals

rc, fails, totals = run_tests()
print(f'unmutated: exit code {rc}; {totals}\n')

for name, what, *pairs in MUTANTS:
    text = original
    for old, new in zip(pairs[0::2], pairs[1::2]):
        if text.count(old) != 1:
            sys.exit(f'{name}: expected the text to replace exactly once, found {text.count(old)}')
        text = text.replace(old, new)
    open(FILE, 'w').write(text)
    import time
    began = time.time()
    try:
        rc, fails, totals = run_tests()
    finally:
        sh('git', 'checkout', '--', FILE)
    print(f'{name}: {what}')
    print(f'  exit code {rc}; {totals}; took {time.time() - began:.0f} s')
    if fails:
        for f in fails:
            print(f'  KILLED BY  {f}')
    else:
        print('  SURVIVED   no test failed')
    print()

print('file restored:', 'yes' if open(FILE).read() == original else 'NO')
