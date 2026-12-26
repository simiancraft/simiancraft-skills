// A probe of the label transitions in skills/fix-github-issue/lib/labels.ts, run from the root of
// a checkout: `bun transition-probe.ts sync` or `bun transition-probe.ts waiting`.
//
// The tracker is a stand-in `gh` executable first on PATH (a separate process the shell under test
// spawns for real) or an injected tracker (`ctx.io`); both write one line a command to the file
// $STANDIN_LOG and take their outcome from $STANDIN_PLAN by the command's ordinal. Every trace
// printed here is read back from that log, not from the code under test.
//
//   sync     prints every scene of the ten synchronous transitions in full. It imports nothing the
//            change adds, so the same file runs at the base and at the head and the two outputs
//            diff line by line.
//   waiting  runs the ten waiting transitions, checks each scene against expectations computed
//            from the clean trace, prints one line a scene, and exits 1 if any check fails.
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const mode = process.argv[2];
const root = process.cwd();
const L = await import(`${root}/skills/fix-github-issue/lib/labels.ts`);
const S = await import(`${root}/skills/fix-github-issue/lib/shell.ts`);
const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const LOG = need('STANDIN_LOG');
const PLAN = need('STANDIN_PLAN');
const READS = need('STANDIN_READS');

const FIXED_TIME = '2026-01-02T03:04:05Z';
const REFUSALS: Record<string, string> = {
  quick: 'GraphQL: was submitted too quickly (addComment)',
  secondary:
    'HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
  primary: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)',
};
const FAILURES: Record<string, string> = {
  forbidden: 'HTTP 403: Resource not accessible by integration',
  exists: 'label with name "x" already exists',
  notfound: "failed to update: 'x' not found",
};

type Line = { n: number; outcome: string; cmd: string };
type Seen = {
  result: string;
  slept: number;
  trace: Line[];
  logged: string[];
  dry: string[];
  closed: string[];
};
type Ctx = Record<string, unknown>;
type Scene = {
  backend: 'gh' | 'io';
  plan?: string[];
  reads?: Record<string, string>;
  dryRun?: boolean;
  /** Begin the stop before the call, or once this many milliseconds have been slept. */
  stop?: 'before' | number;
  finishing?: boolean;
  onClosed?: 'record' | 'throw' | 'none';
};

let scenes = 0;
const setPlan = (plan: string[]) => writeFileSync(PLAN, plan.length ? `${plan.join('\n')}\n` : '');

function outcomeAt(n: number): string {
  for (const line of readFileSync(PLAN, 'utf8').split('\n')) {
    const [ordinal, outcome] = line.split(' ');
    if (!ordinal) continue;
    if (ordinal.endsWith('+') ? n >= Number(ordinal.slice(0, -1)) : Number(ordinal) === n)
      return outcome;
  }
  return 'ok';
}

/** One command of the injected tracker: logged and answered exactly as the stand-in `gh` does it. */
function ioCommand(cmd: string): void {
  const n = readFileSync(LOG, 'utf8').split('\n').length;
  const outcome = outcomeAt(n);
  appendFileSync(LOG, `${n}\t${outcome}\t${cmd.replaceAll('\n', '\\n')}\n`);
  if (outcome in REFUSALS) throw new S.RateLimited(`${cmd}\n${REFUSALS[outcome]}`);
  if (outcome in FAILURES) throw new Error(`${cmd}\n${FAILURES[outcome]}`);
}

function viewOf(reads: Record<string, string>, issue: number): unknown {
  const thread = reads[`view-${issue}-state,comments`];
  let parsed: { state?: string; comments?: unknown[] } = {};
  try {
    parsed = thread ? JSON.parse(thread) : {};
  } catch {
    // A thread that is not JSON has no shape to give an injected tracker.
  }
  const comments = (
    (parsed.comments ?? []) as Array<{
      author: { login: string };
      body: string;
      createdAt: string;
    }>
  ).map((c) => ({ author: c.author.login, body: c.body, createdAt: c.createdAt }));
  return {
    labels: (reads[`view-${issue}-labels`] ?? '')
      .split('\n')
      .filter(Boolean)
      .map((name) => ({ name })),
    state: parsed.state ?? 'OPEN',
    comments,
    closedAt: (reads[`view-${issue}-closedAt`] ?? '').trim() || null,
  };
}

/** Runs `calls` in order on one context and reports everything a caller could see. */
async function run(
  scene: Scene,
  ...calls: Array<(ctx: Ctx, tools: { setPlan: typeof setPlan }) => unknown>
): Promise<Seen & { results: string[] }> {
  const repo = `probe/r${++scenes}`;
  writeFileSync(LOG, '');
  setPlan(scene.plan ?? []);
  rmSync(READS, { recursive: true, force: true });
  mkdirSync(READS, { recursive: true });
  const reads = scene.reads ?? {};
  for (const [name, text] of Object.entries(reads)) writeFileSync(`${READS}/${name}`, text);
  const logged: string[] = [];
  const closed: string[] = [];
  let slept = 0;
  let begun = false;
  const norm = (text: string) =>
    text
      .replaceAll(repo, 'REPO')
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (time) => (time === FIXED_TIME ? time : '<now>'));
  const ctx: Ctx = {
    botLogin: 'loop-bot',
    runId: 'host-1-1',
    dryRun: scene.dryRun ?? false,
    dryRunLog: [],
    project: { repo },
    repoRoot: '.',
    knobs: { maxReviewRounds: 3 },
    log: (line: string) => logged.push(norm(line)),
    sleep: async (ms: number) => {
      slept += ms;
      if (typeof scene.stop === 'number' && slept >= scene.stop && !begun) {
        begun = true;
        S.beginStop();
      }
    },
  };
  if (scene.backend === 'io')
    ctx.io = {
      write: (op: { description: string; argv: string[] }) =>
        ioCommand(`io.write [${op.description}] ${op.argv.join(' ')}`),
      view: (issue: number) => {
        ioCommand(`io.view ${issue}`);
        return viewOf(reads, issue);
      },
    };
  if (scene.onClosed !== 'none')
    ctx.onClosed = (event: unknown) => {
      closed.push(norm(JSON.stringify(event)));
      if (scene.onClosed === 'throw') throw new Error('the board is unreachable');
    };
  const results: string[] = [];
  for (const call of calls) {
    if (scene.stop === 'before') S.beginStop();
    try {
      const value = scene.finishing
        ? await S.finishDespiteStop(async () => call(ctx, { setPlan }))
        : await call(ctx, { setPlan });
      results.push(`returned ${JSON.stringify(value)}`);
    } catch (error) {
      const thrown = error as Error;
      results.push(
        norm(`THREW ${thrown.constructor.name}: ${thrown.message.replaceAll('\n', ' | ')}`),
      );
    }
    S.resetStop();
  }
  const trace = readFileSync(LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [n, outcome, ...cmd] = line.split('\t');
      return { n: Number(n), outcome, cmd: norm(cmd.join('\t')).trim() };
    });
  return {
    result: results.at(-1) ?? '',
    results,
    slept,
    trace,
    logged,
    dry: (ctx.dryRunLog as string[]).map(norm),
    closed,
  };
}

// ---------------------------------------------------------------------------
// The ten transitions
// ---------------------------------------------------------------------------

const EVENT = { kind: 'merged', pr: 99, mergeSha: 'abc123', reason: 'merged as abc123', by: 'worker' };
const MARKER = L.closeMarker('merged', 'worker');
const CLOSE_COMMENT = 'Merged as abc123.';
const threadOf = (state: string, comments: Array<{ login: string; body: string; age: number }>) =>
  JSON.stringify({
    state,
    comments: comments.map((c) => ({
      author: { login: c.login },
      body: c.body,
      createdAt: new Date(Date.now() - c.age).toISOString(),
    })),
  });
const names: string[] = L.loopLabels().map((label: [string, string, string]) => label[0]);
const COUNTS = 'bug\nloop/reviews: 1\nloop/reviews: 2\n';
const ALL = [
  { number: 11, labels: [{ name: 'loop/dlq: review' }, { name: 'loop/reviews: 2' }] },
  { number: 12, labels: [{ name: 'loop/reviews: 3' }] },
  { number: 13, labels: [{ name: 'loop/attempts: 3' }, { name: 'bug' }] },
];
const DLQ_LABELS = [{ name: 'loop/dlq: review' }, { name: 'loop/dlq' }, { name: 'bug' }];

type Transition = {
  name: string;
  reads?: Record<string, string>;
  sync: (ctx: Ctx) => unknown;
  waiting: (ctx: Ctx) => unknown;
};
const TRANSITIONS: Transition[] = [
  {
    name: 'ensureLabels',
    reads: { 'label-list': `${names.slice(0, -2).join('\n')}\n` },
    sync: (c) => L.ensureLabels(c),
    waiting: (c) => L.ensureLabelsWaiting(c),
  },
  {
    name: 'ensureLabel',
    sync: (c) => L.ensureLabel(c, 'probe/one', 'aaaaaa', 'A probe label'),
    waiting: (c) => L.ensureLabelWaiting(c, 'probe/one', 'aaaaaa', 'A probe label'),
  },
  {
    name: 'recordCount',
    sync: (c) => L.recordCount(c, 'reviews', 7, 2),
    waiting: (c) => L.recordCountWaiting(c, 'reviews', 7, 2),
  },
  {
    name: 'clearCount',
    reads: { 'view-7-labels': COUNTS },
    sync: (c) => L.clearCount(c, 'reviews', 7),
    waiting: (c) => L.clearCountWaiting(c, 'reviews', 7),
  },
  {
    name: 'recordCodedBy',
    sync: (c) => L.recordCodedBy(c, 7, 'anthropic'),
    waiting: (c) => L.recordCodedByWaiting(c, 7, 'anthropic'),
  },
  {
    name: 'sendToDlq',
    reads: { 'view-7-labels': COUNTS },
    sync: (c) => L.sendToDlq(c, 7, 'review', 'The review ran out of rounds.'),
    waiting: (c) => L.sendToDlqWaiting(c, 7, 'review', 'The review ran out of rounds.'),
  },
  {
    name: 'liftDlq',
    sync: (c) => L.liftDlq(c, 7, DLQ_LABELS),
    waiting: (c) => L.liftDlqWaiting(c, 7, DLQ_LABELS),
  },
  {
    name: 'repairDurableState',
    reads: { 'view-12-labels': 'loop/reviews: 3\n', 'view-13-labels': 'loop/attempts: 3\nbug\n' },
    sync: (c) => L.repairDurableState(c, ALL, ['wontfix'], { reviews: 3, attempts: 3 }),
    waiting: (c) => L.repairDurableStateWaiting(c, ALL, ['wontfix'], { reviews: 3, attempts: 3 }),
  },
  {
    name: 'closeIssue',
    reads: {
      'view-7-state,comments': threadOf('OPEN', [{ login: 'someone', body: 'hello', age: 60_000 }]),
      'view-7-closedAt': `${FIXED_TIME}\n`,
    },
    sync: (c) => L.closeIssue(c, 7, CLOSE_COMMENT, EVENT),
    waiting: (c) => L.closeIssueWaiting(c, 7, CLOSE_COMMENT, EVENT),
  },
  {
    name: 'parkIssue',
    sync: (c) => L.parkIssue(c, 7, 'Held: a person must decide.'),
    waiting: (c) => L.parkIssueWaiting(c, 7, 'Held: a person must decide.'),
  },
];
const transition = (name: string): Transition => {
  const found = TRANSITIONS.find((t) => t.name === name);
  if (!found) throw new Error(`no transition ${name}`);
  return found;
};
const ANNOUNCED = `${MARKER}\nMerged as abc123.`;
const PENDING = threadOf('OPEN', [{ login: 'loop-bot', body: ANNOUNCED, age: 60_000 }]);

const short = (cmd: string) => (cmd.length > 150 ? `${cmd.slice(0, 149)}…` : cmd);
function show(title: string, seen: Seen & { results?: string[] }, full: boolean): void {
  console.log(`== ${title}`);
  for (const result of seen.results ?? [seen.result]) console.log(`   result: ${result}`);
  console.log(`   slept: ${seen.slept / 1000}s`);
  for (const line of seen.trace)
    console.log(`   ${line.n} ${line.outcome.padEnd(9)} ${full ? line.cmd : short(line.cmd)}`);
  if (full) {
    for (const line of seen.logged) console.log(`   log: ${line}`);
    if (seen.dry.length) console.log(`   dry: ${JSON.stringify(seen.dry)}`);
  }
  for (const event of seen.closed) console.log(`   onClosed: ${event}`);
}

// ---------------------------------------------------------------------------
// sync: every scene of the synchronous forms, printed in full
// ---------------------------------------------------------------------------

async function syncMode(): Promise<void> {
  for (const backend of ['gh', 'io'] as const) {
    for (const t of TRANSITIONS) {
      const base = { backend, reads: t.reads };
      const clean = await run(base, t.sync);
      show(`${t.name} ${backend} clean`, clean, true);
      for (let k = 1; k <= clean.trace.length; k++)
        for (const outcome of ['forbidden', 'quick', 'exists', 'notfound'])
          show(
            `${t.name} ${backend} step ${k} ${outcome}`,
            await run({ ...base, plan: [`${k} ${outcome}`] }, t.sync),
            true,
          );
      show(`${t.name} ${backend} dry run`, await run({ ...base, dryRun: true }, t.sync), true);
      show(`${t.name} ${backend} stopping`, await run({ ...base, stop: 'before' }, t.sync), true);
      show(
        `${t.name} ${backend} stopping, finishing`,
        await run({ ...base, stop: 'before', finishing: true }, t.sync),
        true,
      );
    }
    const close = transition('closeIssue');
    const closeScenes: Array<[string, Scene]> = [
      ['announcement pending', { backend, reads: { ...close.reads, 'view-7-state,comments': PENDING } }],
      [
        'announcement stale',
        {
          backend,
          reads: {
            ...close.reads,
            'view-7-state,comments': threadOf('OPEN', [
              { login: 'loop-bot', body: ANNOUNCED, age: 2 * 3_600_000 },
            ]),
          },
        },
      ],
      [
        'announcement by another account',
        {
          backend,
          reads: {
            ...close.reads,
            'view-7-state,comments': threadOf('OPEN', [
              { login: 'someone', body: ANNOUNCED, age: 60_000 },
            ]),
          },
        },
      ],
      [
        'thread already closed',
        {
          backend,
          reads: {
            ...close.reads,
            'view-7-state,comments': threadOf('CLOSED', [
              { login: 'loop-bot', body: ANNOUNCED, age: 60_000 },
            ]),
          },
        },
      ],
      ['thread unreadable', { backend, reads: { ...close.reads, 'view-7-state,comments': 'not json' } }],
      ['close time empty', { backend, reads: { 'view-7-state,comments': PENDING } }],
      ['onClosed throws', { backend, reads: close.reads, onClosed: 'throw' }],
      ['no onClosed', { backend, reads: close.reads, onClosed: 'none' }],
    ];
    for (const [title, scene] of closeScenes)
      show(`closeIssue ${backend} ${title}`, await run(scene, close.sync), true);
    show(
      `closeIssue ${backend} closed as obsolete`,
      await run({ backend, reads: close.reads }, (c) =>
        L.closeIssue(c, 7, 'Obsolete.', { kind: 'closed', reason: 'obsolete: replaced', by: 'knife' }),
      ),
      true,
    );
    // The corner the hand-off names: a stopping run's refusal whose own text holds the words a
    // catch looks for (the refusal quotes the write's description, which carries the label's name).
    // Calls share one context, and so one memory of which labels were ensured.
    show(
      `ensureLabel ${backend} a label named "... already", first with the stop begun, then without`,
      await run(
        { backend },
        (c) => {
          S.beginStop();
          return L.ensureLabel(c, 'probe/seen already', 'aaaaaa', 'A probe label');
        },
        (c) => L.ensureLabel(c, 'probe/seen already', 'aaaaaa', 'A probe label'),
      ),
      true,
    );
    show(
      `recordCodedBy ${backend} a maker named "not found": clean, then with the stop begun, then clean`,
      await run(
        { backend },
        (c) => L.recordCodedBy(c, 7, 'not found'),
        (c) => {
          S.beginStop();
          return L.recordCodedBy(c, 7, 'not found');
        },
        (c) => L.recordCodedBy(c, 7, 'not found'),
      ),
      true,
    );
  }
}

// ---------------------------------------------------------------------------
// waiting: every scene checked against the clean trace
// ---------------------------------------------------------------------------

let checks = 0;
let failed = 0;
function verdict(title: string, problems: string[], seen: Seen, note = ''): void {
  checks++;
  const asks = seen.trace.length;
  const taken = seen.trace.filter((line) => line.outcome === 'ok').length;
  const facts = `asks=${asks} taken=${taken} slept=${seen.slept / 1000}s${note ? ` ${note}` : ''}`;
  if (problems.length === 0) {
    console.log(`PASS ${title}: ${facts}`);
    return;
  }
  failed++;
  console.log(`FAIL ${title}: ${facts}`);
  for (const problem of problems) console.log(`     ${problem}`);
  show(`${title} (as seen)`, seen, false);
}
const cmds = (lines: Line[]) => lines.map((line) => line.cmd);
const isComment = (cmd: string) => /gh issue comment \d/.test(cmd);
const isClose = (cmd: string) => /gh issue close \d/.test(cmd);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** What two forms of one scene must agree on: the answer, every command and its outcome, the log. */
function parity(sync: Seen, waited: Seen): string[] {
  const problems: string[] = [];
  if (sync.result !== waited.result) problems.push(`result: ${sync.result} != ${waited.result}`);
  if (!same(sync.trace, waited.trace)) problems.push('the traces differ');
  if (!same(sync.logged, waited.logged)) problems.push('the log lines differ');
  if (!same(sync.dry, waited.dry)) problems.push('the dry-run logs differ');
  if (!same(sync.closed, waited.closed)) problems.push('the onClosed events differ');
  if (waited.slept !== 0) problems.push(`slept ${waited.slept} ms`);
  return problems;
}

async function waitingMode(): Promise<void> {
  for (const backend of ['gh', 'io'] as const) {
    for (const t of TRANSITIONS) {
      const base = { backend, reads: t.reads };
      const clean = await run(base, t.sync);
      const steps = cmds(clean.trace);
      console.log(`\n-- ${t.name} on ${backend === 'gh' ? 'the stand-in gh' : 'an injected tracker'}`);
      show(`${t.name} ${backend} synchronous, nothing refused`, clean, false);
      verdict(`${t.name} ${backend} nothing refused, same as synchronous`, parity(clean, await run(base, t.waiting)), clean);

      for (let k = 1; k <= steps.length; k++) {
        for (const wording of ['quick', 'secondary', 'primary']) {
          const seen = await run({ ...base, plan: [`${k} ${wording}`, `${k + 1} ${wording}`] }, t.waiting);
          const problems: string[] = [];
          if (seen.result !== clean.result) problems.push(`result: ${seen.result}`);
          const ok = seen.trace.filter((line) => line.outcome === 'ok');
          if (!same(cmds(ok), steps)) problems.push('the commands taken are not the clean trace, each once');
          const refused = seen.trace.filter((line) => line.outcome !== 'ok');
          if (refused.length !== 2 || refused.some((line) => line.cmd !== steps[k - 1]))
            problems.push('the refused asks are not two asks of the refused step');
          if (!same(refused.map((line) => line.n), [k, k + 1])) problems.push('the refused asks are out of place');
          if (seen.slept !== 180_000) problems.push(`slept ${seen.slept} ms, not 180000`);
          if (!same(seen.closed, clean.closed)) problems.push('the onClosed events differ from the clean run');
          verdict(`${t.name} ${backend} step ${k} refused twice (${wording}), then taken`, problems, seen);
          if (k === Math.min(2, steps.length) && wording === 'quick') show(`${t.name} ${backend} step ${k} refused twice (${wording}), then taken`, seen, false);
        }
        {
          const seen = await run({ ...base, plan: [`${k}+ quick`] }, t.waiting);
          const problems: string[] = [];
          if (!seen.result.startsWith('THREW RateLimitWaitExhausted:')) problems.push(`result: ${seen.result}`);
          if (seen.trace.length !== k + 2) problems.push(`${seen.trace.length} asks, not ${k + 2}`);
          if (!same(cmds(seen.trace.slice(0, k - 1)), steps.slice(0, k - 1))) problems.push('the steps before the refusal differ');
          if (seen.trace.slice(0, k - 1).some((line) => line.outcome !== 'ok')) problems.push('a step before the refusal was not taken');
          if (seen.trace.slice(k - 1).some((line) => line.cmd !== steps[k - 1] || line.outcome !== 'quick'))
            problems.push('an ask after the refusal is not the refused step');
          if (seen.slept !== 180_000) problems.push(`slept ${seen.slept} ms, not 180000`);
          if (seen.closed.length) problems.push('onClosed was told');
          verdict(`${t.name} ${backend} step ${k} refused through every wait`, problems, seen);
          if (k === Math.min(2, steps.length)) show(`${t.name} ${backend} step ${k} refused through every wait`, seen, false);
        }
        {
          const seen = await run({ ...base, plan: [`${k}+ quick`], stop: 30_000 }, t.waiting);
          const problems: string[] = [];
          if (!seen.result.startsWith('THREW RunStopping:')) problems.push(`result: ${seen.result}`);
          if (seen.trace.length !== k) problems.push(`${seen.trace.length} asks, not ${k}`);
          if (!same(cmds(seen.trace), steps.slice(0, k))) problems.push('the asks are not the clean trace up to the refused step');
          if (seen.trace.at(-1)?.outcome !== 'quick') problems.push('the last ask was not the refused one');
          if (seen.slept < 30_000 || seen.slept > 31_000) problems.push(`slept ${seen.slept} ms`);
          if (seen.closed.length) problems.push('onClosed was told');
          verdict(`${t.name} ${backend} step ${k} refused, stop begun 30 s into the wait`, problems, seen);
          if (k === Math.min(2, steps.length)) show(`${t.name} ${backend} step ${k} refused, stop begun 30 s into the wait`, seen, false);
        }
        for (const outcome of ['forbidden', 'exists', 'notfound']) {
          const plan = [`${k} ${outcome}`];
          const sync = await run({ ...base, plan }, t.sync);
          verdict(`${t.name} ${backend} step ${k} fails (${outcome}), same as synchronous`, parity(sync, await run({ ...base, plan }, t.waiting)), sync, sync.result.startsWith('THREW') ? 'threw' : 'returned');
        }
      }
      for (const [title, scene] of [
        ['dry run', { ...base, dryRun: true }],
        ['stop begun before the call', { ...base, stop: 'before' }],
        ['stop begun before the call, finishing', { ...base, stop: 'before', finishing: true }],
      ] as Array<[string, Scene]>) {
        const sync = await run(scene, t.sync);
        verdict(`${t.name} ${backend} ${title}, same as synchronous`, parity(sync, await run(scene, t.waiting)), sync, sync.result.startsWith('THREW') ? 'threw' : 'returned');
      }
    }

    console.log(`\n-- further scenes on ${backend === 'gh' ? 'the stand-in gh' : 'an injected tracker'}`);
    const count = transition('recordCount');
    {
      // The mark finds its label gone, the label is made again, and that create is refused twice.
      const seen = await run({ backend, plan: ['2 notfound', '3 quick', '4 quick'] }, count.waiting);
      const problems: string[] = [];
      if (seen.result !== 'returned 3') problems.push(`result: ${seen.result}`);
      if (!same(seen.trace.map((line) => line.outcome), ['ok', 'notfound', 'quick', 'quick', 'ok', 'ok', 'ok'])) problems.push('the outcomes are not as planned');
      if (seen.trace.filter((line) => line.outcome === 'ok' && line.cmd.includes('--add-label')).length !== 1) problems.push('the count was not marked exactly once');
      if (seen.slept !== 180_000) problems.push(`slept ${seen.slept} ms`);
      verdict(`recordCount ${backend} label gone at the mark, its second create refused twice`, problems, seen);
      show(`recordCount ${backend} label gone at the mark, its second create refused twice`, seen, false);
    }
    {
      const seen = await run({ backend, plan: ['2 notfound', '3+ quick'] }, count.waiting);
      const problems: string[] = [];
      if (!seen.result.startsWith('THREW RateLimitWaitExhausted:')) problems.push(`result: ${seen.result}`);
      if (seen.trace.length !== 5) problems.push(`${seen.trace.length} asks, not 5`);
      if (seen.trace.some((line) => line.outcome === 'ok' && line.cmd.includes('--add-label'))) problems.push('the count was marked');
      verdict(`recordCount ${backend} label gone at the mark, its second create refused through every wait`, problems, seen);
    }
    const one = transition('ensureLabel');
    {
      // A create that was never taken is not remembered: the next call asks for it again.
      const seen = await run({ backend, plan: ['1+ quick'] }, one.waiting, (c, tools) => { tools.setPlan([]); return one.waiting(c); }, one.waiting);
      const problems: string[] = [];
      if (!seen.results[0].startsWith('THREW RateLimitWaitExhausted:')) problems.push(`first call: ${seen.results[0]}`);
      if (seen.results[1] !== 'returned undefined' || seen.results[2] !== 'returned undefined') problems.push(`later calls: ${seen.results.slice(1).join('; ')}`);
      if (!same(seen.trace.map((line) => line.outcome), ['quick', 'quick', 'quick', 'ok'])) problems.push('not three refused asks and then one create');
      verdict(`ensureLabel ${backend} refused through every wait is not remembered; taken once is`, problems, seen);
    }
    {
      const seen = await run({ backend, plan: ['1+ quick'], stop: 30_000 }, one.waiting, (c, tools) => { tools.setPlan([]); return one.waiting(c); }, one.waiting);
      const problems: string[] = [];
      if (!seen.results[0].startsWith('THREW RunStopping:')) problems.push(`first call: ${seen.results[0]}`);
      if (!same(seen.trace.map((line) => line.outcome), ['quick', 'ok'])) problems.push('not one refused ask and then one create');
      verdict(`ensureLabel ${backend} cut short by a stop is not remembered; taken once is`, problems, seen);
    }
    const close = transition('closeIssue');
    const pending = { backend, reads: { ...close.reads, 'view-7-state,comments': PENDING } };
    {
      const clean = await run(pending, close.sync);
      const seen = await run({ ...pending, plan: ['2 quick', '3 quick'] }, close.waiting);
      const problems: string[] = [];
      if (cmds(clean.trace).some(isComment)) problems.push('the synchronous form posted the announcement again');
      if (seen.trace.some((line) => isComment(line.cmd))) problems.push('the announcement was posted again');
      if (!same(cmds(seen.trace.filter((line) => line.outcome === 'ok')), cmds(clean.trace))) problems.push('the commands taken differ from the synchronous form');
      if (seen.trace.filter((line) => line.outcome === 'ok' && isClose(line.cmd)).length !== 1) problems.push('the close was not made exactly once');
      if (seen.closed.length !== 1 || !same(seen.closed, clean.closed)) problems.push('onClosed was not told once, as in the synchronous form');
      verdict(`closeIssue ${backend} announcement pending, the close refused twice`, problems, seen);
      show(`closeIssue ${backend} announcement pending, the close refused twice`, seen, false);
    }
    {
      // The read for an unfinished announcement, refused: the synchronous form goes on to announce;
      // the waiting form asks again, and when every wait is spent it makes nothing more.
      const sync = await run({ backend, reads: close.reads, plan: ['1 quick'] }, close.sync);
      show(`closeIssue ${backend} synchronous, the announcement read refused once`, sync, false);
      const seen = await run({ backend, reads: close.reads, plan: ['1+ quick'] }, close.waiting);
      const problems: string[] = [];
      if (!seen.result.startsWith('THREW RateLimitWaitExhausted:')) problems.push(`result: ${seen.result}`);
      if (seen.trace.length !== 3 || seen.trace.some((line) => line.outcome !== 'quick')) problems.push('not three refused asks of the read and nothing else');
      verdict(`closeIssue ${backend} the announcement read refused through every wait: nothing announced or closed`, problems, seen);
    }
    {
      // Disclosed in the hand-off: the read-back of the close time, refused through every wait.
      const seen = await run({ backend, reads: close.reads, plan: ['4+ quick'] }, close.waiting);
      const problems: string[] = [];
      if (!seen.result.startsWith('THREW RateLimitWaitExhausted:')) problems.push(`result: ${seen.result}`);
      if (seen.trace.filter((line) => line.outcome === 'ok' && isClose(line.cmd)).length !== 1) problems.push('the close was not made exactly once');
      if (seen.closed.length) problems.push('onClosed was told');
      verdict(`closeIssue ${backend} the close-time read refused through every wait: closed, error thrown, onClosed not told`, problems, seen);
    }
    {
      // A stop is already begun and the caller is finishing a merge: the first ask passes, and a
      // refused one is not asked again (the shell policy this change builds on).
      const seen = await run({ backend, reads: close.reads, plan: ['2 quick'], stop: 'before', finishing: true }, close.waiting);
      const problems: string[] = [];
      if (!seen.result.startsWith('THREW RunStopping:')) problems.push(`result: ${seen.result}`);
      if (seen.trace.length !== 2) problems.push(`${seen.trace.length} asks, not 2`);
      if (seen.slept !== 0) problems.push(`slept ${seen.slept} ms`);
      verdict(`closeIssue ${backend} finishing under a stop, the announcement refused: not asked again`, problems, seen);
    }
    {
      // The same, with the read for an unfinished announcement refused: the stop is thrown from the
      // read, and the catch around it does not take the thread for one with no announcement.
      const seen = await run({ backend, reads: close.reads, plan: ['1 quick'], stop: 'before', finishing: true }, close.waiting);
      const problems: string[] = [];
      if (!seen.result.startsWith('THREW RunStopping:')) problems.push(`result: ${seen.result}`);
      if (seen.trace.length !== 1) problems.push(`${seen.trace.length} asks, not 1`);
      if (seen.closed.length) problems.push('onClosed was told');
      verdict(`closeIssue ${backend} finishing under a stop, the announcement read refused: nothing announced or closed`, problems, seen);
    }
    {
      // A refusal whose own text holds the words a catch looks for: the label's description is on
      // the command line an exhausted wait quotes. It is thrown, and the label is not remembered.
      const call = (c: Ctx) => L.ensureLabelWaiting(c, 'probe/three', 'aaaaaa', 'a label that already exists somewhere');
      const seen = await run({ backend, plan: ['1+ quick'] }, call, (c, tools) => { tools.setPlan([]); return call(c); });
      const problems: string[] = [];
      if (!seen.results[0].startsWith('THREW RateLimitWaitExhausted:')) problems.push(`first call: ${seen.results[0]}`);
      if (!same(seen.trace.map((line) => line.outcome), ['quick', 'quick', 'quick', 'ok'])) problems.push('not three refused asks and then one create');
      verdict(`ensureLabel ${backend} a description holding "already exists", refused through every wait: thrown, not remembered`, problems, seen);
    }
    {
      const seen = await run({ backend }, (c) => { S.beginStop(); return L.ensureLabelWaiting(c, 'probe/seen already', 'aaaaaa', 'A probe label'); }, (c) => L.ensureLabelWaiting(c, 'probe/seen already', 'aaaaaa', 'A probe label'));
      const problems: string[] = [];
      if (!seen.results[0].startsWith('THREW RunStopping:')) problems.push(`first call: ${seen.results[0]}`);
      if (seen.results[1] !== 'returned undefined') problems.push(`second call: ${seen.results[1]}`);
      if (!same(seen.trace.map((line) => line.outcome), ['ok'])) problems.push('not one create, made by the second call');
      verdict(`ensureLabel ${backend} a label named "... already", stop begun before the call: thrown, not remembered`, problems, seen);
    }
    {
      // The mark of a maker named "not found", refused through every wait: the exhausted wait quotes
      // the label, and it is thrown where it struck. The label is not made again.
      const seen = await run({ backend, plan: ['2+ quick'] }, (c) => L.recordCodedByWaiting(c, 7, 'not found'));
      const problems: string[] = [];
      if (!seen.result.startsWith('THREW RateLimitWaitExhausted:')) problems.push(`result: ${seen.result}`);
      if (!same(seen.trace.map((line) => line.outcome), ['ok', 'quick', 'quick', 'quick'])) problems.push('not one create and three refused asks of the mark');
      verdict(`recordCodedBy ${backend} a maker named "not found", the mark refused through every wait: no later step`, problems, seen);
    }
    const dlq = transition('sendToDlq');
    {
      // Disclosed in the hand-off: "never twice" holds within one call. A second call after an
      // exhausted one starts the transition again, comment included.
      const seen = await run({ backend, reads: dlq.reads, plan: ['2+ quick'] }, dlq.waiting, (c, tools) => { tools.setPlan([]); return dlq.waiting(c); });
      const comments = seen.trace.filter((line) => line.outcome === 'ok' && isComment(line.cmd)).length;
      const problems: string[] = [];
      if (!seen.results[0].startsWith('THREW RateLimitWaitExhausted:')) problems.push(`first call: ${seen.results[0]}`);
      if (seen.results[1] !== 'returned undefined') problems.push(`second call: ${seen.results[1]}`);
      if (comments !== 2) problems.push(`${comments} comments taken, not 2`);
      verdict(`sendToDlq ${backend} a second call after an exhausted one posts the reason again (${comments} comments)`, problems, seen);
    }
    {
      // Two transitions waiting at once on one clock: each takes its own commands once, in order.
      const park = transition('parkIssue');
      const cleanDlq = cmds((await run({ backend, reads: dlq.reads }, dlq.sync)).trace);
      const cleanPark = cmds((await run({ backend }, (c) => L.parkIssue(c, 8, 'Held: a person must decide.'))).trace);
      const seen = await run({ backend, reads: dlq.reads, plan: ['1 quick', '2 quick', '5 quick'] }, (c) =>
        Promise.all([dlq.waiting(c), L.parkIssueWaiting(c, 8, 'Held: a person must decide.')]),
      );
      const ok = seen.trace.filter((line) => line.outcome === 'ok');
      const of = (issue: string) => cmds(ok).filter((cmd) => cmd.includes(` ${issue} `) || cmd.endsWith(` ${issue}`));
      const problems: string[] = [];
      if (!seen.result.startsWith('returned')) problems.push(`result: ${seen.result}`);
      if (!same(of('7'), cleanDlq)) problems.push('the dead letter did not take its own commands once, in order');
      if (!same(of('8'), cleanPark)) problems.push('the park did not take its own commands once, in order');
      if (ok.length !== cleanDlq.length + cleanPark.length) problems.push('a command was taken that neither transition makes');
      verdict(`sendToDlq and parkIssue ${backend} waiting at once, three asks refused`, problems, seen);
      void park;
    }
  }
  console.log(`\n${checks} scenes checked, ${checks - failed} as expected, ${failed} not`);
  if (failed) process.exit(1);
}

if (mode === 'sync') await syncMode();
else if (mode === 'waiting') await waitingMode();
else throw new Error('usage: bun transition-probe.ts sync|waiting');
