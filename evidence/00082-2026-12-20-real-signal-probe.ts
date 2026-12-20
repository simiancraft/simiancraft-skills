/**
 * Probe: a real SIGINT, delivered while the real `land` (skills/fix-github-issue/lib/pipeline.ts)
 * sits in a synchronous read, with the real stop handler and the real `yieldToStop`.
 *
 *   bun probe-land-real-signal.ts <checkout>
 *
 * For each scenario it starts two processes of its own: a control that gets no signal, and one
 * that gets SIGINT while a synchronous read (`Bun.spawnSync(['sleep', '1'])`) holds the event loop.
 * Each process evaluates the text of `land`, `holdLease`, `mergeAllowed`, and `landedOnUnseenBase`
 * from the checkout's pipeline.ts, as the repository's own `loadFunctions` test helper does, and
 * imports the real `yieldToStop`, `isStopping`, `RunStopping`, `finishDespiteStop`, `isFinishing`
 * (shell.ts), `installStopHandler` (stop.ts), and `boundaryWaived` (land.ts). Every other
 * dependency of `land` is a stub that touches nothing: no tracker, no git, no network.
 *
 * It prints each act `land` takes on the pull request as it is taken, and what `land` returned or
 * threw. It reads the checkout and writes nothing.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Scenario = {
  decision: 'block' | 'merge';
  /** The synchronous read the signal lands in. */
  slow: 'before land is called' | 'effectiveTouches' | 'fetchBase';
  caught?: 'conflict';
  autoMerge?: 'never';
  waived?: boolean;
  /** The lane head as read; anything but the reviewed commit ends the landing as stale. */
  head?: string;
  smoke?: boolean;
  revisionFollows?: boolean;
};
const SCENARIOS: Record<string, Scenario> = {
  rejection: { decision: 'block', slow: 'before land is called' },
  'rejection that conflicts': {
    decision: 'block',
    slow: 'before land is called',
    caught: 'conflict',
  },
  'rejection on the last round': {
    decision: 'block',
    slow: 'before land is called',
    revisionFollows: false,
  },
  'past the merge boundary': { decision: 'merge', slow: 'effectiveTouches', autoMerge: 'never' },
  'waived past the boundary': {
    decision: 'merge',
    slow: 'effectiveTouches',
    autoMerge: 'never',
    waived: true,
    head: 'moved',
  },
  'merge with a smoke command': { decision: 'merge', slow: 'fetchBase', smoke: true },
};

const [root, flag, name] = process.argv.slice(2);
if (!root) throw new Error('usage: bun probe-land-real-signal.ts <checkout>');
const lib = (file: string) => resolve(root, 'skills', 'fix-github-issue', 'lib', file);

async function child(scenario: Scenario): Promise<void> {
  const shell = await import(lib('shell.ts'));
  const { installStopHandler } = await import(lib('stop.ts'));
  const { boundaryWaived } = await import(lib('land.ts'));
  const { topLevelFunction } = await import(resolve(root, 'test', 'source-shape.ts'));

  const noop = () => {};
  const act = (what: string) => console.log(`ACT ${what}`);
  /** The read the signal lands in: it holds the event loop for a second, as a `git` or `gh` child would. */
  let slept = false;
  const slowRead = (where: string) => {
    if (slept || scenario.slow !== where) return;
    slept = true;
    console.log(`READING ${where}`);
    Bun.spawnSync(['sleep', '1']);
    console.log(`READ RETURNED isStopping=${shell.isStopping()}`);
  };
  const deps: Record<string, unknown> = {
    DEFAULT_MAX_POINTS: 2,
    MAX_BASE_REFRESHES: 2,
    // Real: the stop itself.
    isStopping: shell.isStopping,
    yieldToStop: shell.yieldToStop,
    RunStopping: shell.RunStopping,
    finishDespiteStop: shell.finishDespiteStop,
    isFinishing: shell.isFinishing,
    boundaryWaived,
    // Stubs: the lease, the reads, and the acts.
    leaseLost: () => false,
    LeaseLostError: class extends Error {},
    waiverNoted: new Set<number>(),
    effectiveTouches: () => {
      slowRead('effectiveTouches');
      return ['code'];
    },
    sh: (_ctx: unknown, argv: string[]) => {
      if (argv[1] === 'rev-parse')
        return argv.at(-1) === 'origin/main' ? 'A' : (scenario.head ?? 'h');
      if (argv.includes('mergedAt')) return '2026-09-20T00:00:00Z';
      if (argv.includes('mergeCommit')) return 'merge-sha';
      if (argv.at(-1) === '.parents[0].sha') return 'A';
      return '';
    },
    catchUp: async () => scenario.caught ?? null,
    pullRequestMatchesReview: async () => null,
    behindBase: () => [],
    behindBeyondNoise: () => [],
    requiresUpToDate: () => false,
    fetchBase: () => {
      slowRead('fetchBase');
      return 'A';
    },
    checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
    requiredStatusChecks: () => ['ci'],
    awaitGreenChecks: async () => null,
    move: noop,
    liveGate: () => ({ ok: true }),
    trackerIo: noop,
    mutate: (_ctx: unknown, why: string, argv: string[]) => {
      if (argv.includes('--undo')) return act('draft flip');
      const names: Record<string, string> = {
        ready: 'ready flip',
        comment: 'waiver note',
        edit: 'park',
        merge: 'merge',
      };
      act(argv[1] === 'pr' && names[argv[2]] ? names[argv[2]] : `other: ${why}`);
    },
    Bun: {
      spawn: () => {
        act('smoke command');
        return { stdout: null, stderr: null, exited: Promise.resolve(0), signalCode: null };
      },
      sleep: (ms: number) => Bun.sleep(ms),
    },
    SETSID: null,
    children: new Set(),
    killAgent: noop,
    followBase: noop,
    removeWorktree: () => 0,
    closeIssue: async () => {},
    loopNote: (body: string) => body,
    retireLane: noop,
    preserveLaneWork: () => true,
  };
  const source = readFileSync(lib('pipeline.ts'), 'utf8');
  const names = ['land', 'holdLease', 'mergeAllowed', 'landedOnUnseenBase'];
  const parts = names.map((fn) => {
    const match = new RegExp(`^(?:export )?(?:async )?function ${fn}\\(`, 'm').exec(source);
    if (!match) throw new Error(`missing ${fn}`);
    return topLevelFunction(source, match[0]).replace(/^export /, '');
  });
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(parts.join('\n'));
  const api = new Function(...Object.keys(deps), `${js}\nreturn {${names.join(',')}};`)(
    ...Object.values(deps),
  );

  const ctx = {
    botLogin: 'loop-bot',
    runId: 'probe-1-1',
    dryRun: false,
    dryRunLog: [],
    project: {
      repo: 'o/r',
      baseBranch: 'main',
      remote: 'origin',
      ...(scenario.smoke ? { smokeCommand: 'boot' } : {}),
    },
    knobs: {
      checks: 'required',
      autoMerge: scenario.autoMerge ?? 'always',
      smokeTimeoutMinutes: 1,
    },
    landPastBoundary: scenario.waived ? 1 : undefined,
    log: noop,
    step: noop,
  };

  let settled!: () => void;
  const settlement = new Promise<void>((done) => {
    settled = done;
  });
  // The handler waits for the landing to settle before it exits, so its outcome is always printed.
  installStopHandler(
    (message) => console.log(`HANDLER ${message}`),
    () => settlement,
  );
  slowRead('before land is called');
  try {
    const outcome = await api.land(
      ctx,
      { number: 1 },
      7,
      ['code'],
      { review: { decision: scenario.decision, touches: ['code'] }, reviewedSha: 'h' },
      '/fake',
      noop,
      2,
      scenario.revisionFollows ?? true,
    );
    console.log(`OUTCOME returned ${JSON.stringify(outcome)}`);
  } catch (error) {
    const kind = error instanceof shell.RunStopping ? 'RunStopping' : 'Error';
    console.log(`OUTCOME threw ${kind}: ${(error as Error).message}`);
  } finally {
    settled();
  }
}

async function parent(): Promise<void> {
  const git = (...args: string[]) =>
    Bun.spawnSync(['git', '-C', root, ...args], { stdout: 'pipe' }).stdout.toString().trim();
  console.log(`checkout HEAD: ${git('rev-parse', 'HEAD')}`);
  console.log(`checkout status: ${git('status', '--short') || '(clean)'}`);
  console.log(`bun ${Bun.version}`);
  let wrong = 0;
  for (const scenarioName of Object.keys(SCENARIOS)) {
    for (const signal of [false, true]) {
      const proc = Bun.spawn(
        ['bun', import.meta.path, root, '--child', scenarioName, signal ? 'signal' : 'control'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let out = '';
      let sent = false;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        out += decoder.decode(chunk.value);
        if (signal && !sent && out.includes('READING ')) {
          sent = true;
          proc.kill('SIGINT');
        }
      }
      const code = await proc.exited;
      const stderr = (await new Response(proc.stderr).text()).trim();
      const lines = out.trim().split('\n');
      const heard = lines.findIndex((line) => line.startsWith('READ RETURNED'));
      const late = lines.slice(heard + 1).filter((line) => line.startsWith('ACT '));
      console.log(`\n=== ${scenarioName}: ${signal ? 'SIGINT during the read' : 'control, no signal'}`);
      for (const line of lines) console.log(`  ${line}`);
      if (stderr) console.log(`  STDERR ${stderr}`);
      console.log(`  exit code ${code}`);
      if (signal) {
        if (!sent) wrong++;
        console.log(
          `  => acts on the pull request after the signalled read: ${late.length === 0 ? 'none' : late.map((l) => l.slice(4)).join(', ')}`,
        );
        if (late.length > 0) wrong++;
      }
    }
  }
  console.log(
    `\nscenarios in which an act followed a signalled read, or no signal could be sent: ${wrong}`,
  );
  process.exit(wrong === 0 ? 0 : 1);
}

if (flag === '--child') {
  const scenario = SCENARIOS[name ?? ''];
  if (!scenario) throw new Error(`unknown scenario ${name}`);
  await child(scenario);
} else {
  await parent();
}
