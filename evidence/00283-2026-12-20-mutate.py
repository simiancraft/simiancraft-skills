#!/usr/bin/env python3
"""
Mutation check for issue 279. Run from the root of a clean checkout of simiancraft-skills:

    python3 mutate.py

Each mutant removes one part of the change in skills/fix-github-issue/lib/agent.ts, runs the two
test files the change touches, prints the tests that failed, and restores the file with
`git checkout`. A mutant no test fails for is printed as SURVIVED.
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
   "  await stopLeftovers(proc);\n", ""),
  ('M4', 'signalStarted signals the process group and not the scope',
   "  if (proc.scope) signalScope(proc.scope, sig);\n", ""),
  ('M5', 'killAgent signals the process group and not the scope',
   "    signalStarted(proc, sig);\n",
   "    try {\n      process.kill(-proc.pid, sig);\n    } catch {\n      // no such group\n    }\n"),
  ('M6', 'leftRunning looks at the process group and never at the scope',
   "  if (!proc.scope || !SYSTEMCTL) return false;\n", "  if (proc.pid > 0) return false;\n"),
  ('M7', 'stopLeftovers sends SIGTERM and never SIGKILL',
   "  signalStarted(proc, 'SIGKILL');\n  for (let checks", "  for (let checks"),
  ('M8', 'shutdownAgents escalates with SIGKILL to the process group and not the scope',
   "    signalStarted(proc, 'SIGKILL');\n", "    " + GROUP_ONLY + "\n"),
]

env = {k: v for k, v in os.environ.items() if k not in ('CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT')}
env['NO_COLOR'] = '1'

def sh(*argv):
    return subprocess.run(argv, capture_output=True, text=True, env=env)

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

for name, what, old, new in MUTANTS:
    if original.count(old) != 1:
        sys.exit(f'{name}: expected the text to replace exactly once, found {original.count(old)}')
    open(FILE, 'w').write(original.replace(old, new))
    try:
        rc, fails, totals = run_tests()
    finally:
        sh('git', 'checkout', '--', FILE)
    print(f'{name}: {what}')
    print(f'  exit code {rc}; {totals}')
    if fails:
        for f in fails:
            print(f'  KILLED BY  {f}')
    else:
        print('  SURVIVED   no test failed')
    print()

print('file restored:', 'yes' if open(FILE).read() == original else 'NO')
