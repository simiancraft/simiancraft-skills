/**
 * Probe: a real SIGINT, delivered while the frame around a lane (`fixIssue` and `redriveIssue` in
 * skills/fix-github-issue/lib/pipeline.ts, `resumeStranded` in skills/fix-github-issue/lib/resume.ts)
 * sits in a synchronous read, with the real stop handler, the real `yieldToStop`, and the real
 * `recordThrow`.
 *
 *   bun 00084-2026-12-20-real-signal-probe.ts <checkout>
 *
 * For each scenario it starts two processes of its own: a control that gets no signal, and one
 * that gets SIGINT while a synchronous read (`Bun.spawnSync(['sleep', '1'])`) holds the event loop.
 * Each process evaluates the text of `phaseOfLane`, `move`, `recordThrow`, `fixIssue`, and
 * `redriveIssue` from the checkout's pipeline.ts and of `resumeStranded` from its resume.ts, as the
 * repository's own `loadFunctions` test helper does, and imports the real `yieldToStop`,
 * `isStopping`, and `RunStopping` (shell.ts) and `installStopHandler` (stop.ts). Every other
 * dependency is a stub that touches nothing: no tracker, no git, no network. The step inside the
 * frame (`workIssue`, or `reviewAndLand`) is a stub that puts the card in a landing lane with the
 * real `move`, and then throws a plain Error after its read, or meets the real stop gate.
 *
 * It prints each act the frame takes as it is taken (the draft flip, a dead letter, a counted
 * failure, the retirement of the lane), every line the frame logs, and what the frame returned or
 * threw. It reads the checkout and writes nothing.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Scenario = {
  frame: 'fixIssue' | 'redriveIssue' | 'resumeStranded';
  /** Whether the pull request a redrive continues is ready, so the redrive returns it to draft. */
  ready?: boolean;
  /** What the step inside the frame does after its read. */
  step: 'throws' | 'gates';
  /** The synchronous read the signal lands in. */
  slow: 'isDraft' | "the step's read";
};
const SCENARIOS: Record<string, Scenario> = {
  'redriveIssue, a ready pull request': {
    frame: 'redriveIssue',
    ready: true,
    step: 'gates',
    slow: 'isDraft',
  },
  'fixIssue, a read that throws': { frame: 'fixIssue', step: 'throws', slow: "the step's read" },
  'redriveIssue, a read that throws': {
    frame: 'redriveIssue',
    step: 'throws',
    slow: "the step's read",
  },
  'resumeStranded, a read that throws': {
    frame: 'resumeStranded',
    step: 'throws',
    slow: "the step's read",
  },
  'fixIssue, a gate that refuses': { frame: 'fixIssue', step: 'gates', slow: "the step's read" },
  'redriveIssue, a gate that refuses': {
    frame: 'redriveIssue',
    step: 'gates',
    slow: "the step's read",
  },
};

const [root, flag, name] = process.argv.slice(2);
if (!root) throw new Error('usage: bun 00084-2026-12-20-real-signal-probe.ts <checkout>');
const lib = (file: string) => resolve(root, 'skills', 'fix-github-issue', 'lib', file);

async function child(scenario: Scenario): Promise<void> {
  const shell = await import(lib('shell.ts'));
  const { installStopHandler } = await import(lib('stop.ts'));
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

  const ctx = {
    botLogin: 'loop-bot',
    runId: 'probe-1-1',
    dryRun: false,
    dryRunLog: [],
    project: { repo: 'o/r', baseBranch: 'main', remote: 'origin', worktreeRoot: '../wt' },
    knobs: { checks: 'required', maxWorkerAttempts: 3, pointScale: [1, 2, 3, 5, 8] },
    seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
    log: (message: string) => console.log(`LOG ${message}`),
    step: noop,
  };
  const issue = { number: 1, title: 'issue', labels: [] };

  // Assigned below; the step needs the real `move` the loaded functions share.
  let api: Record<string, (...args: unknown[]) => unknown>;
  const step = async () => {
    api.move(ctx, issue, 'F3');
    slowRead("the step's read");
    if (scenario.step === 'throws') throw new Error('the checks could not be read');
    await shell.yieldToStop('settle a landing');
    return { outcome: 'merged' };
  };

  const shared: Record<string, unknown> = {
    // Real: the stop itself.
    isStopping: shell.isStopping,
    yieldToStop: shell.yieldToStop,
    RunStopping: shell.RunStopping,
    // Stubs: the claim, the lease, the lane's lock, and the step the frame guards.
    trackerIo: noop,
    liveGate: () => ({ ok: true }),
    claim: async () => ({ release: noop }),
    keepClaimed: () => noop,
    killAgentsOn: () => 0,
    inFlight: new Map(),
    lockLane: noop,
    unlockLane: noop,
    keepsOut: () => false,
    leaseLost: () => false,
    LeaseLostError: class extends Error {},
    reviewAndLand: step,
    retireLane: () => act('retire the lane'),
  };
  const load = (file: string, names: string[], deps: Record<string, unknown>, prefix = '') => {
    const source = readFileSync(lib(file), 'utf8');
    const parts = names.map((fn) => {
      const match = new RegExp(`^(?:export )?(?:async )?function ${fn}\\(`, 'm').exec(source);
      if (!match) throw new Error(`missing ${fn}`);
      return topLevelFunction(source, match[0]).replace(/^export /, '');
    });
    const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(prefix + parts.join('\n'));
    return new Function(...Object.keys(deps), `${js}\nreturn {${names.join(',')}};`)(
      ...Object.values(deps),
    );
  };
  const pipelineSource = readFileSync(lib('pipeline.ts'), 'utf8');
  const laneKeyOf = /^const laneKeyOf = [\s\S]*?;$/m.exec(pipelineSource);
  if (!laneKeyOf) throw new Error('missing laneKeyOf');
  api = load(
    'pipeline.ts',
    ['phaseOfLane', 'move', 'recordThrow', 'fixIssue', 'redriveIssue'],
    {
      ...shared,
      DEFAULT_MAX_POINTS: 2,
      ceilingFor: (_labels: unknown, _points: unknown, ceiling: number) => ceiling,
      labelPoints: () => null,
      assertDistinctMakers: noop,
      pipelineSeat: (context: { seats: Record<string, unknown> }, role: string) =>
        context.seats[role],
      worktreeFor: () => '/fake',
      worktreeAtPullRequest: () => '/fake',
      isDraft: () => {
        slowRead('isDraft');
        return !scenario.ready;
      },
      mutate: (_ctx: unknown, why: string, argv: string[]) =>
        act(argv.includes('--undo') ? 'draft flip' : `other: ${why}`),
      sh: () => 'h',
      catchUp: () => null,
      runWorker: async () => ({ verdict: 'fixed', reason: 'proved', pr: 7 }),
      settleTerminalVerdict: async () => null,
      workIssue: step,
      openPullFor: () => 7,
      deadLetter: (_ctx: unknown, _issue: unknown, phase: string) => {
        act(`dead letter: ${phase}`);
        return { outcome: 'dlq' };
      },
      countFailure: () => {
        act('counted failure');
        return { outcome: 'failed' };
      },
    },
    `const lastLane = new Map();\n${laneKeyOf[0]}\n`,
  );
  const resumed = load('resume.ts', ['resumeStranded'], {
    ...shared,
    pool: async (items: unknown[], _width: number, work: (item: unknown) => Promise<void>) => {
      for (const item of items) await work(item);
    },
    existsSync: () => true,
    parkForInspection: noop,
    recordThrow: api.recordThrow,
  });

  let settled!: () => void;
  const settlement = new Promise<void>((done) => {
    settled = done;
  });
  // The handler waits for the frame to settle before it exits, so its outcome is always printed.
  installStopHandler(
    (message) => console.log(`HANDLER ${message}`),
    () => settlement,
  );
  try {
    let outcome: unknown;
    if (scenario.frame === 'fixIssue') outcome = await api.fixIssue(ctx, issue);
    else if (scenario.frame === 'redriveIssue')
      outcome = await api.redriveIssue(ctx, issue, { number: 7, branch: 'fix-1' }, null);
    else
      outcome = await resumed.resumeStranded(
        ctx,
        [{ issue, cwd: '/fake', result: { pr: 7 } }],
        1,
        2,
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
          `  => acts after the signalled read: ${late.length === 0 ? 'none' : late.map((l) => l.slice(4)).join(', ')}`,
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
