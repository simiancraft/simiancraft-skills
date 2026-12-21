/**
 * Probe for issue 279: what an agent started and left running, after `runAgent` returns.
 *
 * Run from the root of a checkout of simiancraft-skills:
 *
 *   bun probe-detached.ts
 *
 * It imports the checkout's own `skills/fix-github-issue/lib/agent.ts` and drives `runAgent` with
 * shell commands in place of an engine CLI, so the same file runs unchanged at any commit. Each
 * case starts a child, lets the agent end (at the cap, or on its own), and then asks whether the
 * child is still running. Anything left alive is killed by the probe before the next case.
 *
 * Lines starting with `RESULT` hold values that do not vary between runs; `detail` lines hold
 * pids, timings, and unit names.
 *
 * Version 2 keeps the six cases of probe-detached.ts as they were and appends three, in which the
 * detached child keeps the started command's stdout or stderr open. For those three it also prints
 * the command's log, whether the run returned before the cap, and the BindsTo= of its scope.
 *
 *   bun probe-detached-v2.ts            every case
 *   bun probe-detached-v2.ts held       the three appended cases alone
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

const ISSUE = 9279;
const scratch = mkdtempSync(join(tmpdir(), 'probe-279-'));
const lines: string[] = [];
const ctx = createContext({
  project: {
    name: 'Probe',
    repo: 'o/probe',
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
  repoRoot: scratch,
  invokeRoot: scratch,
  promptsDirs: [join(lib, '..', 'prompts')],
  dryRun: false,
  runDir: join(scratch, 'runs'),
  botLogin: 'loop-bot',
  io: new FakeTracker('loop-bot', [fakeIssue(ISSUE, { labels: [{ name: 'size: 1' }] })]),
  log: (m: string) => lines.push(m),
  step: () => {},
});

type Stat = { state: string; ppid: number; pgrp: number; sid: number };
function stat(pid: number): Stat | null {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    return { state: rest[0], ppid: Number(rest[1]), pgrp: Number(rest[2]), sid: Number(rest[3]) };
  } catch {
    return null;
  }
}
/** Running means present and not a zombie waiting to be reaped. */
const running = (pid: number) => {
  const s = stat(pid);
  return s !== null && s.state !== 'Z';
};
const cmdline = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ');
  } catch {
    return '(gone)';
  }
};
const cgroup = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('/').pop() ?? '';
  } catch {
    return '(gone)';
  }
};
const mask = (s: string) => s.replace(/-[0-9a-f]{8}\.scope/g, '-<8 hex>.scope');
function units(): string[] {
  const out = Bun.spawnSync(
    ['systemctl', '--user', 'list-units', `loop-${ISSUE}-*`, '--all', '--no-legend', '--plain'],
    { stdout: 'pipe', stderr: 'ignore' },
  );
  return out.stdout
    .toString()
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[0])
    .filter(Boolean);
}

/** Reports its pid, then sleeps. `sh -c` runs it; the wrappers below decide where it lives. */
const SLEEPER = `sh -c 'echo $$ > child.pid; exec sleep 300'`;
const WAIT = 'while [ ! -s child.pid ]; do sleep 0.02; done';
/** A session of its own, started from a subshell that exits at once: the usual shape of a daemon. */
const daemon = (body: string, redirect = '> /dev/null 2>&1') => `( setsid ${body} ${redirect} & )`;

type Case = {
  name: string;
  what: string;
  argv: string[];
  capMs: number;
  /** Stop waiting on the run after this long; a run that has not returned is reported as such. */
  giveUpMs?: number;
  /** Appended in version 2: print the log, the cap comparison, and the scope's BindsTo=. */
  held?: true;
};

const cases: Case[] = [
  {
    name: 'cap-daemon',
    what: 'the agent starts a child in a session of its own, then runs past the cap',
    argv: ['sh', '-c', `${daemon(SLEEPER)}; ${WAIT}; sleep 300`],
    capMs: 2000,
  },
  {
    name: 'exit-daemon',
    what: 'the agent starts a child in a session of its own, then exits 0 on its own a second later',
    argv: ['sh', '-c', `${daemon(SLEEPER)}; ${WAIT}; sleep 1; exit 0`],
    capMs: 30_000,
  },
  {
    name: 'exit-same-group',
    what: "the agent backgrounds a child that stays in the agent's own process group, then exits 0 on its own a second later",
    argv: ['sh', '-c', `${SLEEPER} > /dev/null 2>&1 & ${WAIT}; sleep 1; exit 0`],
    capMs: 30_000,
  },
  {
    name: 'cap-job-group',
    what: 'the agent is a shell with job control, so its background job leads a process group of its own; then it runs past the cap',
    argv: ['bash', '-c', `set -m; ${SLEEPER} > /dev/null 2>&1 & ${WAIT}; sleep 300`],
    capMs: 2000,
  },
  {
    name: 'exit-daemon-ignores-term',
    what: 'the detached child ignores SIGTERM; the agent exits 0 on its own a second later',
    argv: [
      'sh',
      '-c',
      `${daemon(`sh -c 'trap "" TERM; echo $$ > child.pid; while :; do sleep 1; done'`)}; ${WAIT}; sleep 1; exit 0`,
    ],
    capMs: 30_000,
  },
  {
    name: 'exit-daemon-holds-output',
    what: "the detached child keeps the agent's stdout open and would end by itself after 15 s; the agent exits 0 after 1 s; the cap is 2 s",
    argv: [
      'sh',
      '-c',
      `${daemon(`sh -c 'echo $$ > child.pid; exec sleep 15'`, '')}; ${WAIT}; sleep 1; exit 0`,
    ],
    capMs: 2000,
    giveUpMs: 25_000,
  },
  {
    name: 'exit-holds-stdout',
    what: "the command prints a line, starts a detached child that keeps its stdout open and would end by itself after 30 s, and exits 0 after 1 s; the cap is 15 s",
    argv: [
      'sh',
      '-c',
      `echo "the answer"; ${daemon(`sh -c 'echo $$ > child.pid; exec sleep 30'`, '2> /dev/null')}; ${WAIT}; sleep 1; exit 0`,
    ],
    capMs: 15_000,
    giveUpMs: 45_000,
    held: true,
  },
  {
    name: 'exit-holds-stderr',
    what: "the same, with the child keeping the command's stderr open and its stdout closed",
    argv: [
      'sh',
      '-c',
      `echo "the answer"; ${daemon(`sh -c 'echo $$ > child.pid; exec sleep 30'`, '> /dev/null')}; ${WAIT}; sleep 1; exit 0`,
    ],
    capMs: 15_000,
    giveUpMs: 45_000,
    held: true,
  },
  {
    name: 'exit-holds-stdout-ignores-term',
    what: "the detached child keeps the command's stdout open and ignores SIGTERM; the command exits 0 after 1 s; the cap is 20 s",
    argv: [
      'sh',
      '-c',
      `echo "the answer"; ${daemon(`sh -c 'trap "" TERM; echo $$ > child.pid; while :; do sleep 1; done'`, '2> /dev/null')}; ${WAIT}; sleep 1; exit 0`,
    ],
    capMs: 20_000,
    giveUpMs: 40_000,
    held: true,
  },
];

async function runCase(c: Case): Promise<void> {
  console.log(`\n== ${c.name}: ${c.what}`);
  console.log(`detail ${c.name} agent argv: ${JSON.stringify(c.argv)}`);
  const original = ENGINES.fixture.command;
  const before = agent.agentTimeout.ms;
  ENGINES.fixture.command = () => c.argv;
  agent.agentTimeout.ms = c.capMs;
  const cwd = join(scratch, 'wt', c.name);
  mkdirSync(cwd, { recursive: true });
  const pidFile = join(cwd, 'child.pid');
  lines.length = 0;
  const startedAt = Date.now();
  let returned = false;
  const run = agent
    .runAgent(ctx, 'worker', ISSUE, cwd, { engine: 'fixture', model: 'unused' }, 'prompt')
    .finally(() => {
      returned = true;
    });
  try {
    while (!existsSync(pidFile) || readFileSync(pidFile, 'utf8').trim() === '') await Bun.sleep(10);
    await Bun.sleep(150);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    const held = [...agent.children][0] as { pid: number; scope?: string } | undefined;
    const child = stat(pid);
    const lead = held ? stat(held.pid) : null;
    if (child && lead && held) {
      console.log(
        `detail ${c.name} while the agent runs: agent pid ${held.pid} (pgrp ${lead.pgrp}, sid ${lead.sid}); child pid ${pid} (pgrp ${child.pgrp}, sid ${child.sid}, ppid ${child.ppid} = ${cmdline(child.ppid)})`,
      );
      console.log(`RESULT ${c.name} child shares the agent's process group: ${child.pgrp === lead.pgrp}`);
      console.log(`RESULT ${c.name} child shares the agent's session: ${child.sid === lead.sid}`);
      console.log(`RESULT ${c.name} agent's cgroup: ${mask(cgroup(held.pid))}`);
      console.log(`RESULT ${c.name} child's cgroup: ${mask(cgroup(pid))}`);
      console.log(`detail ${c.name} units named loop-${ISSUE}-* while the agent runs: ${JSON.stringify(units())}`);
      if (c.held) {
        const unit = cgroup(held.pid);
        const shown = unit.endsWith('.scope')
          ? Bun.spawnSync(['systemctl', '--user', 'show', unit, '-p', 'BindsTo', '--value'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().trim()
          : '';
        console.log(`RESULT ${c.name} BindsTo= of the command's scope: ${unit.endsWith('.scope') ? shown || '(empty)' : '(no scope)'}`);
      }
    } else {
      console.log(`detail ${c.name} sampled too late: agent ${held?.pid} ${JSON.stringify(lead)}, child ${pid} ${JSON.stringify(child)}`);
    }
    const giveUp = c.giveUpMs ?? 60_000;
    const result = await Promise.race([run, Bun.sleep(giveUp).then(() => null)]);
    const took = Date.now() - startedAt;
    if (!returned) {
      console.log(`RESULT ${c.name} runAgent returned: false (still waiting after ${giveUp / 1000} s)`);
    } else {
      console.log(`RESULT ${c.name} runAgent returned: true`);
      console.log(
        `RESULT ${c.name} run: exitCode ${result?.exitCode}, timedOut ${result?.timedOut === true}`,
      );
    }
    console.log(`detail ${c.name} runAgent took ${(took / 1000).toFixed(1)} s (cap ${c.capMs / 1000} s)`);
    if (c.held && returned) {
      console.log(`RESULT ${c.name} runAgent returned before the cap: ${took < c.capMs}`);
      const path = (result as { logPath?: string } | null)?.logPath;
      const log = path && existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').slice(1) : [];
      console.log(`RESULT ${c.name} log lines after the header: ${JSON.stringify(log)}`);
    }
    for (const l of lines) console.log(`detail ${c.name} driver log: ${mask(l.trim()).replaceAll(scratch, '<scratch>')}`);
    // A moment for a killed child to be reaped, so a zombie is not read as running.
    let alive = running(pid);
    for (let checks = 0; alive && checks < 40; checks++) {
      await Bun.sleep(50);
      alive = running(pid);
    }
    console.log(`RESULT ${c.name} child still running after runAgent returned: ${alive}`);
    if (alive) {
      const s = stat(pid);
      console.log(`detail ${c.name} survivor: pid ${pid}, ppid ${s?.ppid} = ${s ? cmdline(s.ppid) : ''}, cgroup ${mask(cgroup(pid))}`);
      process.kill(pid, 'SIGKILL');
      console.log(`detail ${c.name} the probe killed pid ${pid} itself`);
    }
    console.log(`RESULT ${c.name} units named loop-${ISSUE}-* left loaded: ${units().length}`);
    await run.catch(() => {});
  } finally {
    ENGINES.fixture.command = original;
    agent.agentTimeout.ms = before;
  }
}

console.log(`probe-detached-v2${process.argv[2] === 'held' ? ' held' : ''} at ${Bun.spawnSync(['git', 'rev-parse', 'HEAD']).stdout.toString().trim()}`);
console.log(`exports of agent.ts that name a scope: ${JSON.stringify(Object.keys(agent).filter((k) => /scope/i.test(k)).sort())}`);
console.log(`scopeAvailable(): ${typeof agent.scopeAvailable === 'function' ? agent.scopeAvailable() : 'not exported at this commit'}`);
const only = process.argv[2] === 'held';
for (const c of cases) if (!only || c.held) await runCase(c);

/** What the agent itself is handed, with or without a scope around it. */
async function passThrough(): Promise<void> {
  const name = 'pass-through';
  console.log(`\n== ${name}: the agent prints its role, directory, and second argument, writes to stderr, and exits 7`);
  // A shell variable, a doubled dollar, and a percent sign, written as a prompt might carry them.
  const argument = ['costs $5 at $', '{HOME}, pid $', '$, 100%n'].join('');
  const argv = [
    'sh',
    '-c',
    'echo "role=$LOOP_ROLE"; echo "dir=$(basename "$PWD")"; printf "arg=%s\\n" "$1"; echo "to stderr" >&2; exit 7',
    'sh',
    argument,
  ];
  console.log(`detail ${name} agent argv: ${JSON.stringify(argv)}`);
  const original = ENGINES.fixture.command;
  ENGINES.fixture.command = () => argv;
  const cwd = join(scratch, 'wt', name);
  mkdirSync(cwd, { recursive: true });
  lines.length = 0;
  try {
    const run = await agent.runAgent(ctx, 'worker', ISSUE, cwd, { engine: 'fixture', model: 'unused' }, 'prompt');
    console.log(`RESULT ${name} run: exitCode ${run.exitCode}, timedOut ${run.timedOut === true}`);
    const log = readFileSync(run.logPath, 'utf8').trim().split('\n');
    console.log(`detail ${name} log header: ${mask(log[0].replace(/^\S+ /, '<time> '))}`);
    for (const l of log.slice(1)) console.log(`RESULT ${name} log: ${l}`);
  } finally {
    ENGINES.fixture.command = original;
  }
}
if (!only) await passThrough();

/** What a scope costs an agent that starts nothing: five runs of `true`. */
async function overhead(): Promise<void> {
  const name = 'overhead';
  console.log(`\n== ${name}: five runs of an agent that is the command \`true\``);
  const original = ENGINES.fixture.command;
  ENGINES.fixture.command = () => ['true'];
  const cwd = join(scratch, 'wt', name);
  mkdirSync(cwd, { recursive: true });
  const took: number[] = [];
  try {
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      await agent.runAgent(ctx, 'worker', ISSUE, cwd, { engine: 'fixture', model: 'unused' }, 'prompt');
      took.push(Math.round(performance.now() - t));
    }
  } finally {
    ENGINES.fixture.command = original;
  }
  console.log(`detail ${name} runAgent took, in ms: ${JSON.stringify(took)}`);
  console.log(`RESULT ${name} units named loop-${ISSUE}-* left loaded: ${units().length}`);
}
if (!only) await overhead();
rmSync(scratch, { recursive: true, force: true });
console.log('\nprobe done');
process.exit(0);
