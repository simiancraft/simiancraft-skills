// Driver for probe-service-names.sh (issue 279). Started as the main process of a transient user
// service, with the checkout as its working directory:
//
//   bun probe-service-names-driver.ts <directory> cap|exit
//
// It runs one command to its end through the checkout's own runAgent, as a driver does, with the
// owner agent.ts read from this process's own cgroup (nothing sets agentScope.owner). The command
// starts a child in a session of its own; before the child writes its pid it records its session,
// its cgroup, the units the manager holds as bound to the service (BoundBy of the service, asked by
// the name in <directory>/service), and, where it is in a scope, that scope's BindsTo. With `cap`
// the command then sleeps past a 2 s cap; with `exit` it exits 0. The driver reads the child once,
// at runAgent's return, with nothing awaited, and writes returned.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, mode] = process.argv.slice(2);
const ISSUE = 8279;
const lib = join(process.cwd(), 'skills', 'fix-github-issue', 'lib');
const { FakeTracker, fakeIssue } = await import(
  join(process.cwd(), 'skills', 'carve-github-issue', 'lib', 'fake-tracker.ts')
);
const { agentScope, agentTimeout, runAgent } = await import(join(lib, 'agent.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { ENGINES } = await import(join(lib, 'engines.ts'));

writeFileSync(join(dir, 'owner.json'), JSON.stringify(agentScope.owner));
writeFileSync(join(dir, 'driver.cgroup'), readFileSync('/proc/self/cgroup', 'utf8'));
const child =
  `setsid sh -c 'ps -o sid= -p $$ > child.sid; cat /proc/self/cgroup > child.cgroup; ` +
  `systemctl --user show --property=BoundBy --value "$(cat ${join(dir, 'service')})" > service.bound-by; ` +
  `u=$(sed "s#.*/##" /proc/self/cgroup); case $u in *.scope) systemctl --user show --property=BindsTo --value "$u" > scope.binds-to;; esac; ` +
  `echo $$ > child.pid; exec sleep 60' > /dev/null 2>&1 & ` +
  `while [ ! -s child.pid ]; do sleep 0.02; done; ${mode === 'cap' ? 'sleep 60' : 'exit 0'}`;
ENGINES.fixture.command = () => ['sh', '-c', child];
agentTimeout.ms = 2000;
const lines: string[] = [];
const ctx = createContext({
  project: {
    name: 'Test',
    repo: 'o/cap',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: 'evidence',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'fib',
    sharedServices: [],
    portBase: 9000,
    portSpan: 10,
    pathAliases: [],
    sourceExtensions: ['.ts'],
    alwaysInvalidates: [],
    touchPaths: { migration: [], ci: [] },
    worktreeRoot: 'wt',
  },
  knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
  seats: { worker: { engine: 'fixture', model: 'unused' }, reviewer: { engine: 'fixture2' } },
  repoRoot: dir,
  invokeRoot: dir,
  promptsDirs: [join(lib, '..', 'prompts')],
  dryRun: false,
  runDir: join(dir, 'runs'),
  botLogin: 'loop-bot',
  io: new FakeTracker('loop-bot', [fakeIssue(ISSUE, { labels: [{ name: 'size: 1' }] })]),
  log: (m: string) => lines.push(m),
  step: () => {},
});
const cwd = join(dir, 'wt', `issue-${ISSUE}`);
mkdirSync(cwd, { recursive: true });
const began = Date.now();
const run = await runAgent(
  ctx,
  'worker',
  ISSUE,
  cwd,
  { engine: 'fixture', model: 'unused' },
  'prompt',
);
// Read once, at the return, with no wait and before anything is cleaned up.
let childRunning = false;
try {
  const pid = readFileSync(join(cwd, 'child.pid'), 'utf8').trim();
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  childRunning = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
} catch {
  // no such process
}
writeFileSync(
  join(dir, 'returned.json'),
  JSON.stringify({ run, childRunning, lines, took: Date.now() - began }),
);
