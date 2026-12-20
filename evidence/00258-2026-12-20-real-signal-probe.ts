// A probe, not part of the change: runs reviewAndLand from a given pipeline.ts in this process,
// with the repository's real stop handler, stop flag, and yieldToStop, and delivers a real SIGINT
// to this process from inside one real synchronous read (a child that signals its parent and then
// reads a moment longer). Every settlement is a stub that prints its name and what isStopping()
// answered when it began.
//
// usage: bun real-signal-probe.ts <repo-root> <path-to-pipeline.ts> <scenario> <signal|quiet>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [root, pipelinePath, scenarioName, mode] = process.argv.slice(2) as [string, string, string, string];
const lib = join(root, 'skills', 'fix-github-issue', 'lib');
const shell = await import(join(lib, 'shell.ts'));
const { installStopHandler } = await import(join(lib, 'stop.ts'));
const { claim } = await import(join(root, 'skills', 'carve-github-issue', 'lib', 'claims.ts'));
const { FakeTracker, fakeIssue } = await import(
  join(root, 'skills', 'carve-github-issue', 'lib', 'fake-tracker.ts')
);
const { topLevelFunction } = await import(join(root, 'test', 'source-shape.ts'));
const { RunStopping, isStopping, yieldToStop } = shell;

type Scenario = {
  /** Which read the signal lands in. `before` is a read made before reviewAndLand is called. */
  signalAt: string;
  consumed?: number;
  rounds?: number;
  first?: { pr?: number; touches?: string[] };
  caught?: unknown;
  cap?: number;
  decision?: 'merge' | 'block';
  landing?: unknown;
  real?: string[];
  draft?: boolean;
  red?: string;
};
const moved = { before: 'a', after: 'b', overlap: ['src/x.ts'], netChangeIntact: true };
const scenarios: Record<string, Scenario> = {
  'entry: budget already spent': { signalAt: 'before', consumed: 3 },
  'entry: result names no pull request': { signalAt: 'before', first: {} },
  'catch-up came back moved (reproof draft flip)': { signalAt: 'head', caught: moved },
  'catch-up came back moved, past the refresh cap': { signalAt: 'head', caught: moved, cap: 0 },
  'real review finds the pull request in draft': { signalAt: 'isDraft', real: ['review'], draft: true },
  'landing answered revise (round count)': { signalAt: 'queue', decision: 'block', landing: 'revise' },
  'landing answered revise on the last round': {
    signalAt: 'queue',
    decision: 'block',
    landing: 'revise',
    rounds: 3,
  },
  'landing computed a dead letter': { signalAt: 'queue', landing: { dlq: 'the checks are red' } },
  'landing computed a park': { signalAt: 'queue', landing: { park: 'the merge boundary' } },
  'real landing finds red checks': { signalAt: 'checks', real: ['land'], red: 'ci failed' },
  'landing confirmed the merge': { signalAt: 'queue', landing: 'merged' },
};
const scenario = scenarios[scenarioName];
if (!scenario) throw new Error(`no scenario ${scenarioName}`);

// One real synchronous read. At the named site, and only with `signal`, the child signals this
// process and reads on, so the signal is pending and unheard when the read returns.
const read =
  <T>(site: string, value: T) =>
  () => {
    const signals = mode === 'signal' && site === scenario.signalAt;
    Bun.spawnSync(['sh', '-c', `${signals ? `kill -INT ${process.pid}; ` : ''}sleep 0.2`]);
    if (signals) console.log(`SIGNAL sent during the ${site} read; isStopping() after it returned: ${isStopping()}`);
    return value;
  };
const act = (name: string) => console.log(`ACT ${name} (isStopping() said ${isStopping()})`);

const deps: Record<string, unknown> = {
  preserveLaneWork: () => true,
  retireLane: () => {},
  keepsOut: () => false,
  lockLane: () => {},
  unlockLane: () => {},
  leaseLost: () => false,
  LeaseLostError: class extends Error {},
  holdLease: () => {},
  isFinishing: () => false,
  finishDespiteStop: (record: () => unknown) => record(),
  loopNote: (body: string) => body,
  pipelineSeat: (ctx: { seats: Record<string, unknown> }, role: string) => ctx.seats[role],
  seatMaker: () => 'openai',
  recordCodedBy: () => {},
  // The real stop, not a model of it.
  isStopping,
  yieldToStop,
  RunStopping,
  DEFAULT_MAX_POINTS: 2,
  MAX_BASE_REFRESHES: scenario.cap ?? 3,
  reviewCount: () => scenario.consumed ?? 0,
  sh: read('head', 'h'),
  catchUp: read('catchUp', scenario.caught ?? null),
  move: () => {},
  review: async () =>
    read('review', {
      review: { decision: scenario.decision ?? 'merge', blocking: ['fix defect'] },
      reviewedSha: 'h',
    })(),
  serializePullMaster: async (_c: unknown, _i: unknown, _s: unknown, action: () => unknown) =>
    'landing' in scenario ? read('queue', scenario.landing)() : action(),
  isDraft: read('isDraft', scenario.draft ?? false),
  dirtyPaths: read('dirtyPaths', []),
  effectiveTouches: read('touches', ['code']),
  mergeAllowed: () => true,
  boundaryWaived: () => false,
  waiverNoted: new Set<number>(),
  checksOn: read('checksOn', { names: ['ci'], passed: ['ci'] }),
  requiredStatusChecks: read('required', ['ci']),
  requiresUpToDate: read('upToDate', false),
  pullRequestMatchesReview: async () => read('matches', null)(),
  awaitGreenChecks: async () => read('checks', scenario.red ?? null)(),
  fetchBase: read('fetchBase', 'A'),
  behindBase: read('behindBase', []),
  behindBeyondNoise: read('behindNoise', []),
  trackerIo: () => {},
  liveGate: read('liveGate', { ok: true }),
  deadLetter: (_c: unknown, _i: unknown, phase: string) => {
    act(`deadLetter:${phase}`);
    return { outcome: 'dlq' };
  },
  recordReview: () => {
    act('recordReview');
    return scenario.rounds ?? 1;
  },
  parkIssue: () => act('parkIssue'),
  mutate: (_c: unknown, description: string) => act(`mutate:${description}`),
  runWorker: async () => {
    act('runWorker');
    return { verdict: 'failed', reason: 'the scenario ends here' };
  },
  countFailure: () => ({ outcome: 'failed' }),
};
const names = ['reviewAndLand', 'provedBeneath', ...(scenario.real ?? [])];
const source = readFileSync(pipelinePath, 'utf8');
const parts = names.map((name) => {
  const match = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm').exec(source);
  if (!match) throw new Error(`missing ${name}`);
  return topLevelFunction(source, match[0]).replace(/^export /, '');
});
const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(parts.join('\n'));
const api = new Function(...Object.keys(deps), `${js}\nreturn {${names.join(',')}};`)(
  ...Object.values(deps),
);

const io = new FakeTracker('loop-bot', [fakeIssue(1)]);
const ctx = {
  botLogin: 'loop-bot',
  runId: 'host-1-1',
  dryRun: false,
  dryRunLog: [],
  io,
  project: { repo: 'o/r', baseBranch: 'main', remote: 'origin', worktreeRoot: '../wt' },
  knobs: { checks: 'required', checksTimeoutMinutes: 10, maxWorkerAttempts: 3, maxReviewRounds: 3, pointScale: [1, 2, 3, 5, 8] },
  seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
  log: () => {},
  step: () => {},
} as never;
installStopHandler((m: string) => console.log(`HANDLER ${m.split(';')[0]}`));
// A held claim, as a real lane has: the handler waits for the lane to unwind before it exits.
const handle = await claim(ctx, io, 1, 'working');
if (handle === 'busy') throw new Error('busy');
try {
  read('before', undefined)();
  const outcome = await api.reviewAndLand(
    ctx,
    { number: 1, labels: [] },
    '/fake',
    scenario.first ?? { pr: 7, touches: ['code'] },
    2,
    () => {},
  );
  console.log(`RETURNED ${JSON.stringify(outcome)}`);
} catch (error) {
  if (!(error instanceof RunStopping)) throw error;
  console.log(`THREW RunStopping: ${(error as Error).message}`);
  throw error;
} finally {
  handle.release();
}
