// What does a prover read when it is asked to prove a change again?
//
//   bun 00175-2026-12-20-reproof-brief-probe.ts <checkout>
//
// For the checkout it is pointed at, this script evaluates the real `reviewAndLand`,
// `redriveIssue`, `runWorker`, and `laneBranch` from skills/fix-github-issue/lib/pipeline.ts and
// the real `runProve`, `briefText`, `gateText`, `decidingCommand`, and `ciCoverageText` from
// skills/prove-github-issue/lib/prove.ts, as source text, and renders the real
// skills/prove-github-issue/prompts/prove.md through the checkout's own `renderPrompt` with the
// checkout's own project config. Everything that would touch git, gh, or an agent is a stub
// declared below. It imports no test file and no test helper.
//
// Part 1 drives each of the three turns that ask for proof again as far as the agent call, and
// prints the brief section of the prompt that call was handed.
// Part 2 drives the base-moved turn with a prover that answers `unprovable`, to show who gets the
// next turn.
// Part 3 drives it with a prover that commits and answers `proved`, to show what its answer earns.
//
// Exit code: 1 when any brief in part 1 tells the prover it may change code, else 0.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');
const at = (path: string) => join(checkout, path);
const git = (...args: string[]) =>
  Bun.spawnSync(['git', '-C', checkout, ...args]).stdout.toString().trim();

const PIPELINE = 'skills/fix-github-issue/lib/pipeline.ts';
const PROVE = 'skills/prove-github-issue/lib/prove.ts';
const TEMPLATE = 'skills/prove-github-issue/prompts/prove.md';

console.log(`checkout HEAD   ${git('rev-parse', 'HEAD')}`);
for (const path of [PIPELINE, PROVE, TEMPLATE])
  console.log(`blob            ${git('rev-parse', `HEAD:${path}`)}  ${path}`);
console.log(`worktree clean  ${git('status', '--porcelain', '--', 'skills') === '' ? 'yes' : 'NO'}`);

/** A top-level function's source: from its declaration to the first `}` alone at column 0. */
function topLevelFunction(source: string, name: string): string {
  const declaration = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm').exec(source);
  if (!declaration) throw new Error(`no top-level function ${name}`);
  const closing = /\r?\n\}(?=\r?\n)/g;
  closing.lastIndex = declaration.index;
  const end = closing.exec(`${source}\n`);
  if (!end) throw new Error(`no closing brace after ${name}`);
  return source.slice(declaration.index, end.index + end[0].length).replace(/^export /, '');
}

/** The named functions of one source file, evaluated with exactly the dependencies given. */
function load(path: string, names: string[], deps: Record<string, unknown>) {
  const source = readFileSync(at(path), 'utf8');
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(
    names.map((name) => topLevelFunction(source, name)).join('\n'),
  );
  return new Function(...Object.keys(deps), `${js}\nreturn {${names.join(',')}};`)(
    ...Object.values(deps),
    // biome-ignore lint/suspicious/noExplicitAny: functions built from source text have no static type.
  ) as any;
}

const { renderPrompt } = await import(at('skills/fix-github-issue/lib/agent.ts'));
const { PROOF_FILE } = await import(at('skills/fix-github-issue/lib/control-files.ts'));
const project = (await import(at('burn-down-github-issues.config.ts'))).default.project;

const noop = () => {};
const ctx = {
  botLogin: 'loop-bot',
  runId: 'probe-1',
  dryRun: false,
  dryRunLog: [],
  io: {},
  repoRoot: checkout,
  invokeRoot: checkout,
  runDir: '/nonexistent',
  promptsDirs: [],
  project,
  knobs: {
    checks: 'required',
    checksTimeoutMinutes: 10,
    maxWorkerAttempts: 3,
    maxReviewRounds: 3,
    pointScale: [1, 2, 3, 5, 8],
  },
  seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
  log: noop,
  step: noop,
};

// ---- the stubbed world ------------------------------------------------------------------------

type Answer = Record<string, unknown>;
/** What the stub agent does on each prover turn: optionally move the lane's head, then answer. */
let proverTurns: Array<{ commits?: string; answer: Answer }> = [];
let laneHead = 'a'.repeat(40);
let attemptsSpent = 0;
const prompts: string[] = [];
const coderTurns: Array<{ kind: string; branch: string; text: string }> = [];
const proveResults: Answer[] = [];
const trackerWrites: string[] = [];
let pendingAnswer: Answer | null = null;

const sh = (_ctx: unknown, args: string[]) =>
  args.includes('--abbrev-ref') ? 'fix/a-fixture-branch-1' : laneHead;

// prove.ts: three one-line constants are restated here, because only functions are lifted.
const prove = load(PROVE, ['runProve', 'briefText', 'gateText', 'decidingCommand', 'ciCoverageText'], {
  sh,
  renderPrompt,
  pipelineSeat: (c: typeof ctx, role: 'worker' | 'reviewer') => c.seats[role],
  PROMPTS: at('skills/prove-github-issue/prompts'),
  PROOF_FILE,
  KNOWN: ['proved', 'unprovable', 'needs-decision', 'needs-human', 'failed'],
  TOUCHES: ['code', 'data', 'migration', 'stored-string', 'ci'],
  fail: (issue: number, reason: string) => ({ issue, verdict: 'failed', reason }),
  agentCapMs: () => 60_000,
  logTail: () => '(a probe keeps no agent log)',
  runAgent: async (
    _ctx: unknown,
    _role: string,
    _issue: number,
    _cwd: string,
    _seat: unknown,
    prompt: string,
  ) => {
    prompts.push(prompt);
    const turn = proverTurns.shift();
    if (!turn) throw new Error('the probe scripted no answer for this prover turn');
    if (turn.commits) laneHead = turn.commits;
    pendingAnswer = turn.answer;
    return { logPath: '', exitCode: 0, notRun: false, timedOut: false };
  },
  readResult: () => pendingAnswer,
});

const pipeline = load(PIPELINE, ['reviewAndLand', 'provedBeneath', 'redriveIssue', 'runWorker', 'laneBranch'], {
  // the seam between the two files: the real runProve, with its answer recorded on the way out
  runProve: async (...args: unknown[]) => {
    const result = await prove.runProve(...args);
    proveResults.push(result);
    return result;
  },
  runCode: async (_c: unknown, _i: unknown, _cwd: unknown, _max: unknown, code: (typeof coderTurns)[0]) => {
    coderTurns.push(code);
    return { verdict: 'failed', reason: 'the probe stops at the coder turn' };
  },
  sh,
  move: noop,
  mutate: (_c: unknown, what: string) => trackerWrites.push(what),
  seamCatchUp: async () => 'current',
  attemptCount: () => attemptsSpent,
  recordAttempt: (_c: unknown, _n: number, spent: number) => spent + 1,
  unprovedComment: (_run: string, _branch: string, _sha: string, brief: string) => brief,
  codedComment: () => '',
  placeWork: () => {
    throw new Error('placeWork is not reached by a turn that carries feedback');
  },
  // reviewAndLand's world: one approving review, then a landing that finds the base moved
  reviewCount: () => 0,
  catchUp: () => null,
  MAX_BASE_REFRESHES: 3,
  review: async () => ({ review: { decision: 'merge', blocking: [] }, reviewedSha: laneHead }),
  serializePullMaster: (_c: unknown, _i: unknown, _s: unknown, action: () => unknown) => action(),
  land: async () => ({
    reproof: { before: 'b'.repeat(40), after: laneHead, overlap: ['src/x.ts'], netChangeIntact: true },
  }),
  settleTerminalVerdict: async () => null,
  countFailure: (_c: unknown, _i: unknown, reason: string) => ({ outcome: 'failure-counted', reason }),
  // redriveIssue's world
  DEFAULT_MAX_POINTS: 2,
  ceilingFor: (_l: unknown, _p: unknown, c: number) => c,
  labelPoints: () => null,
  assertDistinctMakers: noop,
  trackerIo: noop,
  liveGate: () => ({ ok: true }),
  claim: async () => ({ release: noop }),
  keepClaimed: () => noop,
  worktreeAtPullRequest: () => '/fake',
  inFlight: new Map(),
  isDraft: () => true,
  removeWorktree: noop,
  deadLetter: () => ({ outcome: 'dlq' }),
  // what every settlement asks of the run
  preserveLaneWork: () => true,
  retireLane: noop,
  keepsOut: () => false,
  lockLane: noop,
  unlockLane: noop,
  isStopping: () => false,
  RunStopping: class extends Error {},
  leaseLost: () => false,
  LeaseLostError: class extends Error {},
  holdLease: noop,
  isFinishing: () => false,
  yieldToStop: async () => {},
  finishDespiteStop: (record: () => unknown) => record(),
  loopNote: (body: string) => body,
  pipelineSeat: (c: typeof ctx, role: 'worker' | 'reviewer') => c.seats[role],
  seatMaker: () => 'fixture-maker',
  recordCodedBy: noop,
});

const reset = (turns: typeof proverTurns, spent = 0) => {
  proverTurns = turns;
  laneHead = 'a'.repeat(40);
  attemptsSpent = spent;
  prompts.length = 0;
  coderTurns.length = 0;
  proveResults.length = 0;
  trackerWrites.length = 0;
};
const stop = { answer: { issue: 1, verdict: 'failed', reason: 'the probe stops at the prover turn' } };
const baseMoved = () =>
  pipeline.reviewAndLand(ctx, { number: 1, title: 'a fixture issue', labels: [] }, '/fake', { pr: 7 }, 2, noop);
const resumed = (landing: boolean) =>
  pipeline.redriveIssue(ctx, { number: 1, title: 'a fixture issue', labels: [] }, { number: 7, branch: 'fix/a-fixture-branch-1' }, null, { landing });

// ---- part 1: the brief each turn hands the prover -----------------------------------------------

const briefSection = (prompt: string) => {
  const start = prompt.indexOf('## Your brief');
  const end = prompt.indexOf('\n## ', start + 1);
  if (start < 0 || end < 0) throw new Error('the rendered prompt has no "## Your brief" section');
  return prompt.slice(start, end).trim();
};
const yn = (value: boolean) => (value ? 'yes' : 'no');
let allowing = 0;

console.log('\n================ PART 1: what the prover is handed ================');
for (const [name, drive] of [
  ['base moved into what the proof covers (reviewAndLand, land returned a reproof)', baseMoved],
  ['pull request lost its driver (redriveIssue, no objection, landing: false)', () => resumed(false)],
  ['pull request cleared to land (redriveIssue, no objection, landing: true)', () => resumed(true)],
] as const) {
  reset([stop]);
  await drive();
  if (prompts.length !== 1) throw new Error(`${name}: expected one prover turn, saw ${prompts.length}`);
  const prompt = prompts[0] ?? '';
  const flatPrompt = prompt.replace(/\s+/g, ' ');
  const brief = briefSection(prompt);
  const allows = /change code only/i.test(brief);
  const forbids = brief.includes('Change no code');
  if (allows) allowing++;
  console.log(`\n---- ${name}`);
  console.log(`prompt: ${prompt.length} characters, unfilled {{placeholders}}: ${(prompt.match(/\{\{[A-Z_]+\}\}/g) ?? []).length}`);
  console.log(`template tells the prover "You did not write this change, and you do not change it":  ${yn(flatPrompt.includes('You did not write this change, and you do not change it'))}`);
  console.log(`template tells the prover "You push nothing to" its branch:                          ${yn(flatPrompt.includes('You push nothing to `fix/a-fixture-branch-1`'))}`);
  console.log(`verdict file in the prompt offers \`unprovable\`:                                     ${yn(prompt.includes('"verdict": "proved | unprovable | '))}`);
  console.log(`brief tells the prover it may change code (/change code only/i):                     ${yn(allows)}`);
  console.log(`brief tells the prover to change no code:                                            ${yn(forbids)}`);
  console.log(`brief names the verdict \`unprovable\`:                                               ${yn(brief.includes('`unprovable`'))}`);
  console.log(`=> the brief and the template ${allows ? 'CONTRADICT each other' : forbids ? 'AGREE' : 'do not address each other'}`);
  console.log('\nThe section as rendered:\n');
  console.log(brief.replace(/^/gm, '    | '));
}

// ---- part 2: a prover that answers `unprovable` on the base-moved turn --------------------------

console.log('\n================ PART 2: a prover that answers `unprovable` ================');
const refused = {
  answer: {
    issue: 1,
    verdict: 'unprovable',
    reason: 'the fix no longer holds on this head',
    brief: 'FIXTURE BRIEF: src/x.ts renamed parse() to parseLine(); the change still calls parse().',
  },
};
for (const spent of [0, 2]) {
  reset([refused], spent);
  const outcome = await baseMoved();
  console.log(`\n---- attempts already spent: ${spent} of ${ctx.knobs.maxWorkerAttempts}`);
  console.log(`prover turns: ${prompts.length}; coder turns that followed: ${coderTurns.length}`);
  for (const turn of coderTurns) console.log(`coder brief: ${JSON.stringify(turn)}`);
  for (const write of trackerWrites.filter((w) => /proved/.test(w))) console.log(`announced: ${write}`);
  console.log(`reviewAndLand settled as: ${JSON.stringify(outcome)}`);
}

// ---- part 3: a prover that commits a change and answers `proved` --------------------------------

console.log('\n================ PART 3: a prover that commits and answers `proved` ================');
reset([{ commits: 'c'.repeat(40), answer: { issue: 1, verdict: 'proved', reason: 'fixed and proved', pr: 7, sha: 'c'.repeat(40) } }]);
const outcome = await baseMoved();
console.log(`\nlane head given to the prover: ${'a'.repeat(40)}`);
console.log(`lane head after its turn:      ${laneHead}`);
console.log(`runProve returned: ${JSON.stringify(proveResults[0])}`);
console.log(`coder turns that followed: ${coderTurns.length}`);
console.log(`reviewAndLand settled as: ${JSON.stringify(outcome)}`);

console.log(`\nbriefs in part 1 that tell the prover it may change code: ${allowing} of 3`);
process.exit(allowing > 0 ? 1 : 0);
