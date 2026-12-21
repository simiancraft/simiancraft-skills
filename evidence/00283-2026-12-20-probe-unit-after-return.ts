/**
 * Probe for issue 279: when runAgent returns after a command that exited by itself and left
 * nothing behind, is the command's scope unit still loaded, does it hold a process, and how long
 * until the user manager has unloaded it?
 *
 * Run from the root of a checkout of simiancraft-skills:
 *
 *   bun probe-unit-after-return.ts [runs]
 *
 * Each run is one runAgent whose command is `true`. Right after the return, with nothing awaited,
 * the probe lists the units named loop-9279-*; for one that is still loaded it reads the unit's
 * state and the `populated` line of its cgroup, then asks every 5 ms until no such unit is listed.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

const runs = Number(process.argv[2] ?? 20);
const ISSUE = 9279;
const scratch = mkdtempSync(join(tmpdir(), 'probe-279-unit-'));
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
  log: () => {},
  step: () => {},
});
ENGINES.fixture.command = () => ['true'];
const cwd = join(scratch, 'wt');
mkdirSync(cwd, { recursive: true });

const units = () =>
  Bun.spawnSync(['systemctl', '--user', 'list-units', `loop-${ISSUE}-*`, '--all', '--no-legend', '--plain'])
    .stdout.toString().split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
const show = (unit: string, property: string) =>
  Bun.spawnSync(['systemctl', '--user', 'show', '-p', property, '--value', unit]).stdout.toString().trim();

console.log(`probe-unit-after-return at ${Bun.spawnSync(['git', 'rev-parse', 'HEAD']).stdout.toString().trim()}, ${runs} runs`);
console.log(`detail scopeAvailable(): ${typeof agent.scopeAvailable === 'function' ? agent.scopeAvailable() : 'no such export'}`);
let loaded = 0;
let held = 0;
const took: number[] = [];
const gone: number[] = [];
for (let n = 1; n <= runs; n++) {
  const t = performance.now();
  const result = await agent.runAgent(ctx, 'worker', ISSUE, cwd, { engine: 'fixture', model: 'unused' }, 'prompt');
  const returned = performance.now();
  took.push(Math.round(returned - t));
  const left = units();
  let line = `detail run ${n}: exit code ${result.exitCode}; runAgent took ${Math.round(returned - t)} ms; units still loaded at the return: ${left.length}`;
  if (left.length > 0) {
    loaded++;
    const unit = left[0] as string;
    const state = show(unit, 'ActiveState') || 'unknown';
    const path = show(unit, 'ControlGroup');
    let populated = 'no cgroup';
    try {
      if (path) populated = /^populated 1$/m.test(readFileSync(`/sys/fs/cgroup${path}/cgroup.events`, 'utf8')) ? 'populated 1' : 'populated 0';
    } catch {
      populated = 'no cgroup';
    }
    if (populated === 'populated 1') held++;
    let checks = 0;
    while (units().length > 0 && checks < 400) {
      await Bun.sleep(5);
      checks++;
    }
    const ms = Math.round(performance.now() - returned);
    gone.push(ms);
    line += `; its state: ${state}; its cgroup: ${populated}; no unit listed ${ms} ms after the return`;
  }
  console.log(line);
}
console.log(`RESULT runs in which a unit was still loaded when runAgent returned: ${loaded > 0 ? 'some' : 'none'}`);
console.log(`detail runs in which a unit was still loaded when runAgent returned: ${loaded} of ${runs}`);
console.log(`RESULT runs in which that unit's cgroup held a process: ${held} of ${loaded}`);
console.log(`RESULT every such unit was unloaded within 2 s of the return: ${gone.every((ms) => ms < 2000)}`);
console.log(`detail longest time until no unit was listed, in ms: ${gone.length ? Math.max(...gone) : 0}`);
console.log(`detail runAgent took, in ms: least ${Math.min(...took)}, greatest ${Math.max(...took)}`);
rmSync(scratch, { recursive: true, force: true });
process.exit(0);
