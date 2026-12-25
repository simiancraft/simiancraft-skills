/**
 * Probe for issue 279: a stop of the run while an agent has a detached child, and a driver that
 * dies without stopping anything.
 *
 * Run from the root of a checkout of simiancraft-skills, one case per process (a stop is
 * process-wide and is never undone):
 *
 *   bun probe-stop.ts stop-daemon
 *   bun probe-stop.ts stop-daemon-ignores-term
 *   bun probe-stop.ts hold            (runs one agent and waits; the caller kills this process)
 *   bun probe-stop.ts hold-then-exit  (runs one agent, then exits 1 by itself 1.5 s later)
 *
 * Version 2 appends one case and changes nothing else:
 *
 *   bun probe-stop-v2.ts hold-ignores-term  (as hold, with a detached child that ignores SIGTERM)
 *   bun probe-stop-v2.ts hold-handled       (as hold, with the run's own stop handler installed;
 *                                            writes how runAgent ended to $PROBE_DIR/outcome)
 *
 * Version 3 appends one case and changes nothing else:
 *
 *   bun probe-stop-v3.ts hold-handled-ignores-term  (as hold-handled, with a detached child that
 *                                            ignores SIGTERM. When the stop handler has released
 *                                            the lane locks and calls its last callback, the first
 *                                            thing that callback does is read the child and the
 *                                            command's cgroup and write them to
 *                                            $PROBE_DIR/released.line.)
 *
 * Version 4 changes no case and reads two variables, both unset in every earlier use:
 *
 *   PROBE_NO_CGROUP=1          where the checkout's agent.ts has the `cgroupfs` setting, it is
 *                              pointed at a directory that is not there, so agent.ts can read no
 *                              cgroup. The probe's own reads below still go to /sys/fs/cgroup.
 *   PROBE_REAL_SYSTEMCTL=path  the systemctl the probe itself asks for the unit's state at the
 *                              release, so a stand-in on PATH does not answer for it.
 *
 * `stop-*` does what the run's signal handler does first, `shutdownAgents()`, while `runAgent` is
 * in flight, and reports the child when that returns and again when the lane has unwound.
 * `hold` and `hold-then-exit` write `agent.pid` and `child.pid` under $PROBE_DIR.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const lib = join(root, 'skills/fix-github-issue/lib');
const agent = await import(join(lib, 'agent.ts'));
if (process.env.PROBE_NO_CGROUP === '1' && agent.agentScope && 'cgroupfs' in agent.agentScope)
  agent.agentScope.cgroupfs = '/nonexistent-cgroup-hierarchy';
const { ENGINES } = await import(join(lib, 'engines.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { FakeTracker, fakeIssue } = await import(
  join(root, 'skills/carve-github-issue/lib/fake-tracker.ts')
);

const which = process.argv[2] ?? '';
const ISSUE = 9279;
const scratch = process.env.PROBE_DIR ?? mkdtempSync(join(tmpdir(), 'probe-279-stop-'));
const lines: string[] = [];
const ctx = createContext({
  project: {
    name: 'Probe', repo: 'o/probe', remote: 'origin', baseBranch: 'main', evidenceBranch: 'evidence',
    checkCommand: 'true', installCommand: 'true', conventionDocs: [], sizingScale: 'fib',
    sharedServices: [], portBase: 9000, portSpan: 10, pathAliases: [], sourceExtensions: ['.ts'],
    alwaysInvalidates: [], touchPaths: { migration: [], ci: [] }, worktreeRoot: 'wt',
  },
  knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
  seats: { worker: { engine: 'fixture', model: 'unused' }, reviewer: { engine: 'fixture2' } },
  repoRoot: scratch, invokeRoot: scratch, promptsDirs: [join(lib, '..', 'prompts')], dryRun: false,
  runDir: join(scratch, 'runs'), botLogin: 'loop-bot',
  io: new FakeTracker('loop-bot', [fakeIssue(ISSUE, { labels: [{ name: 'size: 1' }] })]),
  log: (m: string) => lines.push(m),
  step: () => {},
});

const running = (pid: number) => {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return raw.slice(raw.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch {
    return false;
  }
};
const settled = async (pid: number) => {
  let alive = running(pid);
  for (let checks = 0; alive && checks < 40; checks++) {
    await Bun.sleep(50);
    alive = running(pid);
  }
  return alive;
};
const cgroup = (pid: number) => {
  try {
    return (readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('/').pop() ?? '').replace(/-[0-9a-f]{8}\.scope/, '-<8 hex>.scope');
  } catch {
    return '(gone)';
  }
};

const WAIT = 'while [ ! -s child.pid ]; do sleep 0.02; done';
const bodies: Record<string, string> = {
  'stop-daemon': `sh -c 'echo $$ > child.pid; exec sleep 300'`,
  'stop-daemon-ignores-term': `sh -c 'trap "" TERM; echo $$ > child.pid; while :; do sleep 1; done'`,
  hold: `sh -c 'echo $$ > child.pid; exec sleep 300'`,
  'hold-then-exit': `sh -c 'echo $$ > child.pid; exec sleep 300'`,
  'hold-ignores-term': `sh -c 'trap "" TERM; echo $$ > child.pid; while :; do sleep 1; done'`,
  'hold-handled': `sh -c 'echo $$ > child.pid; exec sleep 300'`,
  'hold-handled-ignores-term': `sh -c 'trap "" TERM; echo $$ > child.pid; while :; do sleep 1; done'`,
};
const body = bodies[which];
if (!body) {
  console.error('usage: bun probe-stop-v4.ts stop-daemon | stop-daemon-ignores-term | hold | hold-then-exit | hold-ignores-term | hold-handled | hold-handled-ignores-term');
  process.exit(2);
}
const argv = ['sh', '-c', `( setsid ${body} > /dev/null 2>&1 & ); ${WAIT}; sleep 300`];
ENGINES.fixture.command = () => argv;
const cwd = join(scratch, 'wt', which);
mkdirSync(cwd, { recursive: true });
const pidFile = join(cwd, 'child.pid');

if (!which.startsWith('hold')) {
  console.log(`probe-stop ${which} at ${Bun.spawnSync(['git', 'rev-parse', 'HEAD']).stdout.toString().trim()}`);
  console.log(`detail agent argv: ${JSON.stringify(argv)}`);
}
let outcome = 'pending';
// Filled in once the command is up; read by the last callback of the stop handler.
let childPid = 0;
let agentPid = 0;
let agentCgroup = '';
let signalAt = 0;
if (which === 'hold-handled-ignores-term') {
  // Registered ahead of the run's handler, so it runs first: when the signal arrived.
  process.on('SIGTERM', () => {
    signalAt ||= Date.now();
  });
}
if (which.startsWith('hold-handled')) {
  // The handler the run installs: on SIGTERM it begins the stop, takes down what is running, and
  // exits 143. Before that exit, what runAgent did is written down.
  const { installStopHandler } = await import(join(lib, 'stop.ts'));
  installStopHandler(
    (m: string) => lines.push(m),
    async () => {
      if (which === 'hold-handled-ignores-term') {
        // First, with nothing awaited: the handler has just released the lane locks.
        const took = Date.now() - signalAt;
        const child = running(childPid);
        const command = running(agentPid);
        const unit = agentCgroup.split('/').pop() ?? '';
        let populated = 'no such cgroup';
        try {
          populated = /^populated 1$/m.test(readFileSync(`/sys/fs/cgroup${agentCgroup}/cgroup.events`, 'utf8')) ? 'populated 1' : 'populated 0';
        } catch {
          // the cgroup is gone
        }
        const state = Bun.spawnSync([process.env.PROBE_REAL_SYSTEMCTL ?? 'systemctl', '--user', 'show', '-p', 'ActiveState', '--value', unit]).stdout.toString().trim();
        writeFileSync(join(scratch, 'released.line'), `${took} ${child} ${command} ${state || 'unknown'} ${populated}`);
      }
      for (let checks = 0; checks < 100 && outcome === 'pending'; checks++) await Bun.sleep(50);
      writeFileSync(join(scratch, 'outcome'), outcome);
      writeFileSync(join(scratch, 'log'), lines.join('\n'));
    },
  );
}
const run = agent
  .runAgent(ctx, 'worker', ISSUE, cwd, { engine: 'fixture', model: 'unused' }, 'prompt')
  .then(
    (r: { exitCode: number }) => {
      outcome = `returned exit code ${r.exitCode}`;
    },
    (e: Error) => {
      outcome = `threw ${e.constructor.name}`;
    },
  );
while (!existsSync(pidFile) || readFileSync(pidFile, 'utf8').trim() === '') await Bun.sleep(10);
await Bun.sleep(150);
const pid = Number(readFileSync(pidFile, 'utf8'));
const held = [...agent.children][0] as { pid: number };

if (which.startsWith('hold')) {
  childPid = pid;
  agentPid = held.pid;
  try {
    agentCgroup = (readFileSync(`/proc/${held.pid}/cgroup`, 'utf8').split('\n').find((l) => l.startsWith('0::')) ?? '').slice(3);
  } catch {
    // gone already
  }
  writeFileSync(join(scratch, 'agent.pid'), String(held.pid));
  writeFileSync(join(scratch, 'child.pid'), String(pid));
  // What the run's handler does with an error nothing caught: exit code 1, no agent stopped.
  if (which === 'hold-then-exit') setTimeout(() => process.exit(1), 1500);
  await run;
  if (which.startsWith('hold-handled')) {
    writeFileSync(join(scratch, 'outcome'), outcome);
    writeFileSync(join(scratch, 'log'), lines.join('\n'));
    // The stop handler makes the exit, as in a run.
    await Bun.sleep(30_000);
  }
  process.exit(0);
}

console.log(`RESULT ${which} before the stop: agent in ${cgroup(held.pid)}, child in ${cgroup(pid)}, a session of its own`);
const t0 = Date.now();
const survivors = await agent.shutdownAgents();
console.log(`detail ${which} shutdownAgents() returned after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`RESULT ${which} shutdownAgents() reported survivors: ${survivors}`);
console.log(`RESULT ${which} agent still running when shutdownAgents() returned: ${running(held.pid)}`);
console.log(`RESULT ${which} child still running when shutdownAgents() returned: ${await settled(pid)}`);
await run;
console.log(`detail ${which} the lane unwound ${((Date.now() - t0) / 1000).toFixed(1)} s after the stop began`);
console.log(`RESULT ${which} runAgent ${outcome}`);
const alive = await settled(pid);
console.log(`RESULT ${which} child still running after the lane unwound: ${alive}`);
if (alive) {
  process.kill(pid, 'SIGKILL');
  console.log(`detail ${which} the probe killed pid ${pid} itself`);
}
for (const l of lines) console.log(`detail ${which} driver log: ${l.trim().replaceAll(scratch, '<scratch>').replace(/-[0-9a-f]{8}\.scope/, '-<8 hex>.scope')}`);
process.exit(0);
