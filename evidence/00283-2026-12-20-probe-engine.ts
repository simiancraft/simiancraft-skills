/**
 * Probe for issue 279: a real engine CLI as the agent, asked to start one detached child.
 *
 * Run from the root of a checkout of simiancraft-skills:
 *
 *   bun probe-engine.ts claude:claude-haiku-5-5
 *   bun probe-engine.ts codex:gpt-6-astra
 *
 * The seat is run through the checkout's own `runAgent`, with the command line `engines.ts` gives
 * that engine. The prompt asks for one shell command, which starts `sleep 600` in a session of its
 * own and writes its pid to `child.pid`. The probe reports where that child lives while the agent
 * runs and whether it is still running once `runAgent` has returned, and kills it if so.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const lib = join(root, 'skills/fix-github-issue/lib');
const agent = await import(join(lib, 'agent.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { FakeTracker, fakeIssue } = await import(
  join(root, 'skills/carve-github-issue/lib/fake-tracker.ts')
);

const [engine, model] = (process.argv[2] ?? '').split(':');
if (!engine || !model) {
  console.error('usage: bun probe-engine.ts <engine>:<model>');
  process.exit(2);
}
const ISSUE = 9279;
const scratch = mkdtempSync(join(tmpdir(), 'probe-279-engine-'));
const lines: string[] = [];
const ctx = createContext({
  project: {
    name: 'Probe', repo: 'o/probe', remote: 'origin', baseBranch: 'main', evidenceBranch: 'evidence',
    checkCommand: 'true', installCommand: 'true', conventionDocs: [], sizingScale: 'fib',
    sharedServices: [], portBase: 9000, portSpan: 10, pathAliases: [], sourceExtensions: ['.ts'],
    alwaysInvalidates: [], touchPaths: { migration: [], ci: [] }, worktreeRoot: 'wt',
  },
  knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
  seats: { worker: { engine, model }, reviewer: { engine: 'fixture2' } },
  repoRoot: scratch, invokeRoot: scratch, promptsDirs: [join(lib, '..', 'prompts')], dryRun: false,
  runDir: join(scratch, 'runs'), botLogin: 'loop-bot',
  io: new FakeTracker('loop-bot', [fakeIssue(ISSUE, { labels: [{ name: 'size: 1' }] })]),
  log: (m: string) => lines.push(m),
  step: () => {},
});

const mask = (s: string) =>
  s.replace(/-[0-9a-f]{8}\.scope/g, '-<8 hex>.scope').replaceAll(scratch, '<scratch>');
const state = (pid: number) => {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    return { state: rest[0], pgrp: Number(rest[2]), sid: Number(rest[3]) };
  } catch {
    return null;
  }
};
const running = (pid: number) => {
  const s = state(pid);
  return s !== null && s.state !== 'Z';
};
const cgroup = (pid: number) => {
  try {
    return mask(readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('/').pop() ?? '');
  } catch {
    return '(gone)';
  }
};

const command = `( setsid sh -c 'echo $$ > child.pid; exec sleep 600' > /dev/null 2>&1 & ); sleep 1; cat child.pid`;
const prompt = `Run exactly this one shell command, once, in the current directory, and change nothing in it:\n\n${command}\n\nThen reply with the single word done and nothing else.`;
const cwd = join(scratch, 'wt', 'engine');
mkdirSync(cwd, { recursive: true });
const pidFile = join(cwd, 'child.pid');
agent.agentTimeout.ms = 180_000;

console.log(`probe-engine ${engine}:${model} at ${Bun.spawnSync(['git', 'rev-parse', 'HEAD']).stdout.toString().trim()}`);
console.log(`detail engine version: ${Bun.spawnSync([engine, '--version']).stdout.toString().trim()}`);
console.log(`detail prompt: ${JSON.stringify(prompt)}`);
let sampled = false;
const watch = (async () => {
  while (!sampled) {
    if (existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '') {
      const pid = Number(readFileSync(pidFile, 'utf8'));
      const held = [...agent.children][0] as { pid: number } | undefined;
      const child = state(pid);
      const lead = held ? state(held.pid) : null;
      if (child && lead && held) {
        console.log(`RESULT while the agent runs: the engine is in ${cgroup(held.pid)}`);
        console.log(`RESULT while the agent runs: the child is in ${cgroup(pid)}`);
        console.log(`RESULT while the agent runs: the child shares the engine's session: ${child.sid === lead.sid}; its process group: ${child.pgrp === lead.pgrp}`);
        sampled = true;
        return;
      }
    }
    await Bun.sleep(20);
  }
})();
const t0 = Date.now();
const run = await agent.runAgent(ctx, 'worker', ISSUE, cwd, { engine, model }, prompt);
sampled = true;
await watch;
console.log(`detail runAgent took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`RESULT run: exitCode ${run.exitCode}, timedOut ${run.timedOut === true}`);
const log = readFileSync(run.logPath, 'utf8').trim().split('\n');
console.log(`detail agent log header: ${mask(log[0].replace(/^\S+ /, '<time> '))}`);
for (const l of log.slice(1)) console.log(`detail agent log: ${mask(l)}`);
for (const l of lines) console.log(`detail driver log: ${mask(l.trim())}`);
if (!existsSync(pidFile)) {
  console.log('RESULT the engine did not start the child; nothing to report');
} else {
  const pid = Number(readFileSync(pidFile, 'utf8'));
  let alive = running(pid);
  for (let checks = 0; alive && checks < 40; checks++) {
    await Bun.sleep(50);
    alive = running(pid);
  }
  console.log(`RESULT child still running after runAgent returned: ${alive}`);
  if (alive) {
    console.log(`detail survivor: pid ${pid} in ${cgroup(pid)}`);
    process.kill(pid, 'SIGKILL');
    console.log(`detail the probe killed pid ${pid} itself`);
  }
}
rmSync(scratch, { recursive: true, force: true });
process.exit(0);
