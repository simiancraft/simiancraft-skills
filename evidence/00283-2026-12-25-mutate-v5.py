#!/usr/bin/env python3
"""
Mutation check for issue 279. Run from the root of a clean checkout of simiancraft-skills:

    python3 mutate-v5.py            every mutant, one after another
    python3 mutate-v5.py M1 M20     only the named ones

Each mutant changes one part of skills/fix-github-issue/lib/agent.ts, runs the two test files the
change touches, prints the tests that failed, and restores the file with `git checkout`. Where a
test fails, the two files are run a second time over the same mutant: a test that failed both times
is printed as KILLED BY, and one that failed in one run of the two as FAILED ONCE, which does not
count as a kill (one test here starts `bun` under a 400 ms cap and fails on a busy host with no
mutant at all). A mutant no test fails twice for is printed as SURVIVED.

Version 4, for the head f8f186f. M1, M2, M4, M5, M8, M10 to M13, M15, and M16 are the mutants of
mutate-v3.py unchanged. M3, M6, M7, M9, and M14 have the same meaning, written against the new text.
M17 to M19 have the same meaning, written against scopeState (they concern a `systemctl show` that
answered). M20 is new in meaning: it is the reading the head's commit removes (a failed `show`
counts the scope as empty). M21 to M26 are new and each changes one part of what the head's commit
added.

Version 5, for the head 6b079b7. M1 to M10, M12 to M15, and M17 to M26 are the mutants of
mutate-v4.py unchanged. M11 and M16 have the same meaning, written against the new text. M27 to M32
are new and each changes one part of what the head's commit added: how a backslash in the service
name is written into BindsTo= (M27 to M29), and the `_` taken off a name read from a cgroup (M30 to
M32).
"""
import os, re, subprocess, sys, time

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
   "proc.exited.then(() => stopLeftovers(proc));", "proc.exited.then(() => true);"),
  ('M4', 'signalStarted signals the process group and not the scope',
   "  if (proc.scope) signalScope(proc.scope, sig);\n", ""),
  ('M5', 'killAgent signals the process group and not the scope',
   "    signalStarted(proc, sig);\n",
   "    try {\n      process.kill(-proc.pid, sig);\n    } catch {\n      // no such group\n    }\n"),
  ('M6', 'leftRunning looks at the process group and never at the scope',
   "  return proc.scope ? scopeState(proc.scope) !== 'empty' : false;\n", "  return false;\n"),
  ('M7', 'stopLeftovers sends SIGTERM and never SIGKILL',
   "  signalStarted(proc, 'SIGKILL');\n  // On a clock", "  // On a clock"),
  ('M8', 'shutdownAgents escalates with SIGKILL to the process group and not the scope',
   "    signalStarted(proc, 'SIGKILL');\n", "    " + GROUP_ONLY + "\n"),
  ('M9', 'stopLeftovers starts when both output pipes have closed, not on the exit',
   "  const leftovers = proc.exited.then(() => stopLeftovers(proc));\n", "",
   "  if (!(await leftovers))\n", "  if (!(await stopLeftovers(proc)))\n"),
  ('M10', 'shutdownAgents waits for the exit of the process it started and for nothing that process left',
   "    left = left.filter((proc) => !exited.has(proc) || leftRunning(proc));\n",
   "    left = left.filter((proc) => !exited.has(proc));\n"),
  ('M11', 'a scope is not bound to the service that owns the driver',
   "  return [...SCOPE_FLAGS, `--property=BindsTo=${owner.service.replaceAll('\\\\', '\\\\\\\\')}`];\n",
   "  return SCOPE_FLAGS;\n"),
  ('M12', "scopeAvailable does not refuse a driver in another manager's service",
   "  if (owner && !owner.ours) return false;\n", ""),
  ('M13', 'shutdownAgents always reports no survivor',
   "  return left.length;\n", "  return 0;\n"),
  ('M14', 'shutdownAgents does not ask again after SIGKILL before it counts',
   "  while (stillLeft().length > 0 && Date.now() < reaped) await Bun.sleep(50);\n", ""),
  ('M15', 'a child driver that has exited keeps the long grace for what it left',
   "    proc.ownDriver && !exited.has(proc) ? Math.max(graceMs, DRIVER_GRACE_MS) : graceMs;\n",
   "    proc.ownDriver ? Math.max(graceMs, DRIVER_GRACE_MS) : graceMs;\n"),
  ('M16', "owningService calls every service this user's manager's own",
   "    ours: path.slice(0, at).includes(`user@${uid}.service`),\n", "    ours: true,\n"),
  ('M17', 'where `show` answers, scopeState answers as `systemctl is-active` did: the cgroup is not read, and only a unit that is `active` holds a process',
   "    const counted = cgroup ? cgroupState(cgroup) : 'unknown';\n", "    const counted: ScopeState = cgroup ? 'unknown' : 'unknown';\n",
   "    return state === 'inactive' || state === 'failed' ? 'empty' : 'populated';\n", "    return state === 'active' ? 'populated' : 'empty';\n"),
  ('M18', 'where `show` answers, scopeState never reads the cgroup; the unit state alone decides, as where the count cannot be read',
   "    const counted = cgroup ? cgroupState(cgroup) : 'unknown';\n", "    const counted: ScopeState = cgroup ? 'unknown' : 'unknown';\n"),
  ('M19', 'where `show` answers and the cgroup cannot be read, the scope is taken to be empty whatever the unit state',
   "    return state === 'inactive' || state === 'failed' ? 'empty' : 'populated';\n", "    return 'empty';\n"),
  ('M20', 'a `systemctl show` that fails counts the scope as empty (the reading before this commit)',
   "  if (state !== '') {\n", "  if (state === '') return 'empty';\n  if (state !== '') {\n"),
  ('M21', 'after a failed `show` the cgroup is not read without the manager; the answer is unknown',
   "  if (!scopeParent || !existsSync(", "  if (state === '' || !scopeParent || !existsSync("),
  ('M22', 'after a failed `show`, a unit directory that is absent under a parent that is there counts as unknown, not as empty',
   "  return existsSync(`${agentScope.cgroupfs}${scopeParent}/${unit}`) ? 'unknown' : 'empty';\n", "  return 'unknown';\n"),
  ('M23', 'after a failed `show`, the parent cgroup is not checked for being there, so an absent unit directory counts as empty on a hierarchy that cannot be read at all',
   "  if (!scopeParent || !existsSync(`${agentScope.cgroupfs}${scopeParent}/cgroup.events`))\n    return 'unknown';\n",
   "  if (!scopeParent) return 'unknown';\n"),
  ('M24', 'leftRunning counts a scope only when it is shown to hold a process; unknown passes for empty',
   "  return proc.scope ? scopeState(proc.scope) !== 'empty' : false;\n",
   "  return proc.scope ? scopeState(proc.scope) === 'populated' : false;\n"),
  ('M25', 'stopLeftovers resolves true though nothing showed the scope empty after SIGKILL',
   "    if (Date.now() >= reaped) return false;\n", "    if (Date.now() >= reaped) return true;\n"),
  ('M26', 'runAgentOnce logs nothing when stopLeftovers resolves false',
   "  if (!(await leftovers))\n", "  if (!(await leftovers) && process.pid < 0)\n"),
  ('M27', 'the service name is written into BindsTo= as it was read, a backslash left single (the reading before this commit)',
   "owner.service.replaceAll('\\\\', '\\\\\\\\')", "owner.service"),
  ('M28', 'only the first backslash of the service name is doubled',
   "owner.service.replaceAll('\\\\', '\\\\\\\\')", "owner.service.replace('\\\\', '\\\\\\\\')"),
  ('M29', 'each backslash of the service name is written four times',
   "owner.service.replaceAll('\\\\', '\\\\\\\\')", "owner.service.replaceAll('\\\\', '\\\\\\\\\\\\\\\\')"),
  ('M30', 'owningService keeps the `_` a cgroup puts before a unit name (the reading before this commit)',
   "    service: unit.startsWith('_') ? unit.slice(1) : unit,\n", "    service: unit,\n"),
  ('M31', 'owningService takes every leading `_` off the name, not one',
   "    service: unit.startsWith('_') ? unit.slice(1) : unit,\n", "    service: unit.replace(/^_+/, ''),\n"),
  ('M32', 'owningService takes the first character off every name',
   "    service: unit.startsWith('_') ? unit.slice(1) : unit,\n", "    service: unit.slice(1),\n"),
]

env = {k: v for k, v in os.environ.items() if k not in ('CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT')}
env['NO_COLOR'] = '1'

def sh(*argv):
    try:
        return subprocess.run(argv, capture_output=True, text=True, env=env, timeout=900)
    except subprocess.TimeoutExpired as e:
        return subprocess.CompletedProcess(argv, 124, (e.stdout or b'').decode() if isinstance(e.stdout, bytes) else (e.stdout or ''), 'timed out after 900 s')

only = sys.argv[1:]
head = sh('git', 'rev-parse', 'HEAD').stdout.strip()
print(f'mutation check at {head}' + (f' ({" ".join(only)} only)' if only else ''), flush=True)
if sh('git', 'status', '--porcelain', '--', FILE).stdout.strip():
    sys.exit(f'{FILE} is not clean')
original = open(FILE).read()
print(f'tests run for each mutant: bun test {" ".join(TESTS)}\n', flush=True)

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
print(f'unmutated: exit code {rc}; {totals}', flush=True)
for f in fails:
    print(f'  FAILED WITH NO MUTANT  {f}', flush=True)
print(flush=True)

for name, what, *pairs in MUTANTS:
    if only and name not in only:
        continue
    text = original
    for old, new in zip(pairs[0::2], pairs[1::2]):
        if text.count(old) != 1:
            sys.exit(f'{name}: expected the text to replace exactly once, found {text.count(old)}')
        text = text.replace(old, new)
    open(FILE, 'w').write(text)
    began = time.time()
    once = []
    try:
        rc, fails, totals = run_tests()
        if fails:
            rc2, fails2, totals2 = run_tests()
            once = [f for f in fails + fails2 if (f in fails) != (f in fails2)]
            fails = [f for f in fails if f in fails2]
            totals = f'{totals}; second run: exit code {rc2}; {totals2}'
    finally:
        sh('git', 'checkout', '--', FILE)
    print(f'{name}: {what}')
    print(f'  exit code {rc}; {totals}; took {time.time() - began:.0f} s')
    for f in fails:
        print(f'  KILLED BY  {f}')
    for f in dict.fromkeys(once):
        print(f'  FAILED ONCE  {f}')
    if not fails:
        print('  SURVIVED   no test failed' + (' twice' if once else ''))
    print(flush=True)

print('file restored:', 'yes' if open(FILE).read() == original else 'NO', flush=True)
