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
};
const body = bodies[which];
if (!body) {
  console.error('usage: bun probe-stop-v2.ts stop-daemon | stop-daemon-ignores-term | hold | hold-then-exit | hold-ignores-term | hold-handled');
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
if (which === 'hold-handled') {
  // The handler the run installs: on SIGTERM it begins the stop, takes down what is running, and
  // exits 143. Before that exit, what runAgent did is written down.
  const { installStopHandler } = await import(join(lib, 'stop.ts'));
  installStopHandler(
    (m: string) => lines.push(m),
    async () => {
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
  writeFileSync(join(scratch, 'agent.pid'), String(held.pid));
  writeFileSync(join(scratch, 'child.pid'), String(pid));
  // What the run's handler does with an error nothing caught: exit code 1, no agent stopped.
  if (which === 'hold-then-exit') setTimeout(() => process.exit(1), 1500);
  await run;
  if (which === 'hold-handled') {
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
