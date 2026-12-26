import { afterEach, describe, expect, it } from 'bun:test';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import type { CloseEvent, Context } from './context.ts';
import {
  clearCount,
  clearCountWaiting,
  closeIssue,
  closeIssueWaiting,
  closeMarker,
  ensureLabels,
  ensureLabelsWaiting,
  ensureLabelWaiting,
  liftDlq,
  liftDlqWaiting,
  loopLabels,
  parkIssue,
  parkIssueWaiting,
  recordCodedBy,
  recordCodedByWaiting,
  recordCount,
  recordCountWaiting,
  repairDurableState,
  repairDurableStateWaiting,
  sendToDlq,
  sendToDlqWaiting,
} from './labels.ts';
import { scriptedGh } from './scripted-gh.fixture.ts';
import {
  beginStop,
  RATE_LIMIT_WAITS_MS,
  RateLimited,
  RateLimitWaitExhausted,
  RunStopping,
  rateLimitedIn,
  resetStop,
} from './shell.ts';

const QUICK = 'GraphQL: was submitted too quickly (addComment)';
const FORBIDDEN = 'HTTP 403: Resource not accessible by integration';
const ALL_WAITS = RATE_LIMIT_WAITS_MS.reduce((sum, ms) => sum + ms, 0);

/** The first `times` commands that `on` picks fail printing `stderr`: a refusal for rate, unless given. */
type Fault = { on: (line: string) => boolean; times: number; stderr?: string };
const at = (step: string, times: number, stderr?: string): Fault => ({
  on: (line) => line === step,
  times,
  stderr,
});

/** A `gh` command as one line of a trace: its arguments without the repository pin, a body, or a color. */
function lineOf(args: string[]): string {
  const cmd = args.slice(0, args.lastIndexOf('-R'));
  if (cmd[0] === 'label') return cmd[1] === 'create' ? `label create ${cmd[2]}` : 'label list';
  if (cmd[1] === 'comment') return `issue comment ${cmd[2]}`;
  if (cmd[1] === 'view') return `issue view ${cmd[2]} ${cmd[4]}`;
  return cmd.join(' ');
}

const refused = (step: string) => `${step} -> refused`;
/** The commands GitHub took, in order: the trace without the ones it refused or failed. */
const taken = (trace: string[]) => trace.filter((line) => !line.includes(' -> '));

let gh: ReturnType<typeof scriptedGh> | undefined;
afterEach(() => {
  gh?.restore();
  gh = undefined;
  resetStop();
});

/**
 * A context on a scripted `gh` and its clock. `trace` is every command asked, in order, with the
 * ones that failed marked; `reads` is what each read prints, by its trace line. Which labels were
 * ensured is remembered per repository for the life of the process, so each rig names its own.
 */
function rig(
  repo: string,
  faults: Fault[] = [],
  reads: Record<string, string> = {},
  over: Partial<Context> = {},
) {
  gh?.restore();
  const trace: string[] = [];
  const logged: string[] = [];
  const struck = faults.map(() => 0);
  const stand = scriptedGh((args) => {
    const line = lineOf(args);
    const hit = faults.findIndex((fault, i) => fault.on(line) && struck[i] < fault.times);
    if (hit > -1) {
      struck[hit]++;
      const stderr = faults[hit].stderr ?? QUICK;
      trace.push(`${line} -> ${rateLimitedIn(stderr) ? 'refused' : 'failed'}`);
      return { stderr: `${stderr}\n` };
    }
    trace.push(line);
    return { stdout: `${reads[line] ?? ''}\n` };
  });
  gh = stand;
  const ctx = {
    botLogin: 'loop-bot',
    runId: 'host-1-1',
    dryRun: false,
    dryRunLog: [],
    project: { repo },
    repoRoot: '.',
    knobs: { maxReviewRounds: 3 },
    log: (line: string) => logged.push(line),
    sleep: (ms: number) => stand.sleep(ms),
    ...over,
  } as unknown as Context;
  return { ctx, trace, logged, gh: stand };
}

/** One transition under test: its synchronous form, the one that waits, and the commands it makes. */
type Transition = {
  repo: string;
  steps: string[];
  reads?: Record<string, string>;
  atOnce: (ctx: Context) => unknown;
  waiting: (ctx: Context) => Promise<unknown>;
};

let runs = 0;
/** Runs one form of a transition on a rig of its own and reports everything a caller could see. */
async function ran(
  transition: Transition,
  form: 'atOnce' | 'waiting',
  faults: Fault[] = [],
  options: { over?: Partial<Context>; before?: (r: ReturnType<typeof rig>) => void } = {},
) {
  const repo = `${transition.repo}-${++runs}`;
  const r = rig(repo, faults, transition.reads, options.over);
  options.before?.(r);
  let threw: string | null = null;
  try {
    await transition[form](r.ctx);
  } catch (error) {
    const thrown = error as Error;
    threw = `${thrown.constructor.name}: ${thrown.message.replaceAll(repo, 'REPO')}`;
  }
  resetStop();
  return {
    threw,
    trace: r.trace,
    elapsed: r.gh.elapsed,
    logged: r.logged,
    dryRunLog: r.ctx.dryRunLog,
  };
}

/** The claims every transition that waits owes, made of each of its steps in turn. */
function waitsThrough(name: string, transition: Transition) {
  const { steps } = transition;
  describe(name, () => {
    it('makes the commands of the synchronous transition, in its order, when nothing refuses', async () => {
      const atOnce = await ran(transition, 'atOnce');
      const waiting = await ran(transition, 'waiting');
      expect(atOnce.trace).toEqual(steps);
      expect(atOnce.threw).toBeNull();
      expect(waiting).toEqual(atOnce);
      expect(waiting.elapsed).toBe(0);
    });

    it('records the dry run the synchronous transition records, and writes nothing', async () => {
      const over = { dryRun: true };
      const atOnce = await ran(transition, 'atOnce', [], { over });
      const waiting = await ran(transition, 'waiting', [], { over });
      expect(waiting).toEqual(atOnce);
      expect(waiting.dryRunLog.length).toBeGreaterThan(0);
      for (const line of waiting.trace) expect(line).toMatch(/^(label list|issue view) ?/);
    });

    it('refuses a run that is already stopping exactly as the synchronous transition does', async () => {
      const before = () => beginStop();
      const atOnce = await ran(transition, 'atOnce', [], { before });
      const waiting = await ran(transition, 'waiting', [], { before });
      expect(atOnce.threw).toStartWith('RunStopping: the run is stopping; not written: ');
      expect(waiting).toEqual(atOnce);
    });

    it('fails as the synchronous transition does on a failure that is no refusal for rate, at each step', async () => {
      for (const step of steps) {
        const atOnce = await ran(transition, 'atOnce', [at(step, 1, FORBIDDEN)]);
        const waiting = await ran(transition, 'waiting', [at(step, 1, FORBIDDEN)]);
        expect(atOnce.trace).toContain(`${step} -> failed`);
        expect([step, waiting]).toEqual([step, atOnce]);
        expect(waiting.elapsed).toBe(0);
      }
    });

    it('waits out a refusal at each step, and makes every step once', async () => {
      for (const step of steps) {
        const waiting = await ran(transition, 'waiting', [at(step, 2)]);
        expect([step, waiting.threw]).toEqual([step, null]);
        expect(taken(waiting.trace)).toEqual(steps);
        expect(waiting.trace.filter((line) => line.includes(' -> '))).toEqual([
          refused(step),
          refused(step),
        ]);
        expect(waiting.elapsed).toBe(ALL_WAITS);
      }
    });

    it('ends at a refusal that outlasts every wait, at each step: no later step is made', async () => {
      for (const [i, step] of steps.entries()) {
        const waiting = await ran(transition, 'waiting', [at(step, Number.POSITIVE_INFINITY)]);
        expect(waiting.threw).toStartWith('RateLimitWaitExhausted: ');
        expect(waiting.trace).toEqual([
          ...steps.slice(0, i),
          refused(step),
          refused(step),
          refused(step),
        ]);
        expect(waiting.elapsed).toBe(ALL_WAITS);
      }
    });

    it('ends at a stop signalled during the wait, at each step: nothing is asked again', async () => {
      for (const [i, step] of steps.entries()) {
        const waiting = await ran(transition, 'waiting', [at(step, Number.POSITIVE_INFINITY)], {
          before: (r) => r.gh.at(30_000, beginStop),
        });
        expect(waiting.threw).toStartWith('RunStopping: ');
        expect(waiting.trace).toEqual([...steps.slice(0, i), refused(step)]);
        expect(waiting.elapsed).toBe(30_000);
      }
    });

    it('throws the first refusal from the synchronous transition, which waits for nothing', async () => {
      for (const [i, step] of steps.entries()) {
        const atOnce = await ran(transition, 'atOnce', [at(step, Number.POSITIVE_INFINITY)]);
        expect(atOnce.elapsed).toBe(0);
        expect(atOnce.trace.slice(0, i + 1)).toEqual([...steps.slice(0, i), refused(step)]);
      }
    });
  });
}

const CLOSE: Omit<CloseEvent, 'issue' | 'closedAt'> = {
  kind: 'closed',
  reason: 'already-fixed in abc123',
  by: 'worker',
};
const OPEN_THREAD = JSON.stringify({ state: 'OPEN', comments: [] });
const missing = loopLabels()
  .map(([name]) => name)
  .filter((name) => name !== 'needs-decision' && name !== 'spike');

waitsThrough('the loop labels made at start', {
  repo: 'o/wait-labels',
  steps: ['label list', ...missing.map((name) => `label create ${name}`)],
  reads: { 'label list': 'bug\nneeds-decision\nspike' },
  atOnce: (ctx) => ensureLabels(ctx),
  waiting: (ctx) => ensureLabelsWaiting(ctx),
});

waitsThrough('a count', {
  repo: 'o/wait-count',
  steps: [
    'label create loop/attempts: 2',
    'issue edit 7 --add-label loop/attempts: 2',
    'issue edit 7 --remove-label loop/attempts: 1',
  ],
  atOnce: (ctx) => recordCount(ctx, 'attempts', 7, 1),
  waiting: (ctx) => recordCountWaiting(ctx, 'attempts', 7, 1),
});

waitsThrough('a counter taken off', {
  repo: 'o/wait-clear',
  steps: [
    'issue view 7 labels',
    'issue edit 7 --remove-label loop/carves: 1',
    'issue edit 7 --remove-label loop/carves: 2',
  ],
  reads: { 'issue view 7 labels': 'bug\nloop/carves: 1\nloop/carves: 2\nloop/reviews: 1' },
  atOnce: (ctx) => clearCount(ctx, 'carves', 7),
  waiting: (ctx) => clearCountWaiting(ctx, 'carves', 7),
});

waitsThrough("the record of a coder's maker", {
  repo: 'o/wait-coded-by',
  steps: [
    'label create loop/coded-by: anthropic',
    'issue edit 7 --add-label loop/coded-by: anthropic',
  ],
  atOnce: (ctx) => recordCodedBy(ctx, 7, 'anthropic'),
  waiting: (ctx) => recordCodedByWaiting(ctx, 7, 'anthropic'),
});

waitsThrough('a dead letter', {
  repo: 'o/wait-dlq',
  steps: [
    'issue comment 7',
    'issue edit 7 --add-label loop/dlq: work',
    'issue view 7 labels',
    'issue edit 7 --remove-label loop/attempts: 3',
  ],
  reads: { 'issue view 7 labels': 'loop/attempts: 3\nloop/dlq: work' },
  atOnce: (ctx) => sendToDlq(ctx, 7, 'work', 'the worker failed three times'),
  waiting: (ctx) => sendToDlqWaiting(ctx, 7, 'work', 'the worker failed three times'),
});

const HELD = [{ name: 'loop/dlq' }, { name: 'bug' }, { name: 'loop/dlq: landing' }];
waitsThrough('a dead letter lifted', {
  repo: 'o/wait-lift',
  steps: ['issue edit 7 --remove-label loop/dlq', 'issue edit 7 --remove-label loop/dlq: landing'],
  atOnce: (ctx) => liftDlq(ctx, 7, HELD),
  waiting: (ctx) => liftDlqWaiting(ctx, 7, HELD),
});

waitsThrough('an issue parked', {
  repo: 'o/wait-park',
  steps: ['issue comment 7', 'issue edit 7 --add-label loop/parked'],
  atOnce: (ctx) => parkIssue(ctx, 7, 'the checks stayed red'),
  waiting: (ctx) => parkIssueWaiting(ctx, 7, 'the checks stayed red'),
});

waitsThrough('a close', {
  repo: 'o/wait-close',
  steps: [
    'issue view 7 state,comments',
    'issue comment 7',
    'issue close 7 --reason completed',
    'issue view 7 closedAt',
  ],
  reads: {
    'issue view 7 state,comments': OPEN_THREAD,
    'issue view 7 closedAt': '2026-12-26T10:00:00Z',
  },
  atOnce: (ctx) => closeIssue(ctx, 7, 'Already fixed.', CLOSE),
  waiting: (ctx) => closeIssueWaiting(ctx, 7, 'Already fixed.', CLOSE),
});

/** A DLQed issue still counting reviews, one at the review cap never ejected, one redriven by a person, and one held. */
const WRECKS = [
  {
    number: 1,
    labels: [
      { name: 'loop/dlq: review' },
      { name: 'loop/reviews: 2' },
      { name: 'loop/reviews: 3' },
    ],
  },
  { number: 2, labels: [{ name: 'loop/reviews: 3' }] },
  { number: 3, labels: [{ name: 'loop/attempts: 3' }] },
  { number: 4, labels: [{ name: 'loop/attempts: 3' }, { name: 'needs-human' }] },
];
const CAPS = { reviews: 3, attempts: 3 };
waitsThrough('the repair of half-written state', {
  repo: 'o/wait-repair',
  steps: [
    'issue edit 1 --remove-label loop/reviews: 2',
    'issue edit 1 --remove-label loop/reviews: 3',
    'issue comment 2',
    'issue edit 2 --add-label loop/dlq: review',
    'issue view 2 labels',
    'issue edit 2 --remove-label loop/reviews: 3',
    'issue view 3 labels',
    'issue edit 3 --remove-label loop/attempts: 3',
  ],
  reads: { 'issue view 2 labels': 'loop/reviews: 3', 'issue view 3 labels': 'loop/attempts: 3' },
  atOnce: (ctx) => repairDurableState(ctx, WRECKS, ['needs-human'], CAPS),
  waiting: (ctx) => repairDurableStateWaiting(ctx, WRECKS, ['needs-human'], CAPS),
});

describe('a count written by a caller that can wait', () => {
  const create = 'label create loop/reviews: 1';
  const add = 'issue edit 7 --add-label loop/reviews: 1';

  it('answers the new count, and writes the note of a dead letter in full', async () => {
    const r = rig('o/count-answer');
    expect(await recordCountWaiting(r.ctx, 'reviews', 7, 0)).toBe(1);
    expect(r.trace).toEqual([create, add]);
    expect(r.gh.asked[1]).toEqual([
      'issue',
      'edit',
      '7',
      '--add-label',
      'loop/reviews: 1',
      '-R',
      'o/count-answer',
    ]);
    await sendToDlqWaiting(r.ctx, 7, 'landing', 'the checks stayed red');
    const body = r.gh.asked[2][r.gh.asked[2].indexOf('--body') + 1];
    expect(body).toContain('Moved to the landing dead-letter queue.\n\nthe checks stayed red');
  });

  it('is tried again after a refusal that outlasted the waits, without ensuring its label twice', async () => {
    const r = rig('o/count-again', [at(add, 3)]);
    const error = await recordCountWaiting(r.ctx, 'reviews', 7, 0).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(RateLimitWaitExhausted);
    expect(await recordCountWaiting(r.ctx, 'reviews', 7, 0)).toBe(1);
    expect(r.trace).toEqual([create, refused(add), refused(add), refused(add), add]);
  });

  it('ensures afresh a label deleted since it was ensured, once, after waiting out a refusal', async () => {
    const r = rig('o/count-deleted', [at(add, 1), at(add, 1, "'loop/reviews: 1' not found")]);
    await ensureLabelWaiting(r.ctx, 'loop/reviews: 1', 'd4c5f9', 'Review rounds consumed');
    expect(await recordCountWaiting(r.ctx, 'reviews', 7, 0)).toBe(1);
    expect(r.trace).toEqual([create, refused(add), `${add} -> failed`, create, add]);
    expect(r.gh.elapsed).toBe(60_000);
  });

  it('takes a label that already exists as ensured, and counts on it', async () => {
    const exists = 'label with name "loop/reviews: 1" already exists; use `--force` to update';
    const r = rig('o/count-exists', [at(create, 1), at(create, 1, exists)]);
    expect(await recordCountWaiting(r.ctx, 'reviews', 7, 0)).toBe(1);
    expect(r.trace).toEqual([refused(create), `${create} -> failed`, add]);
  });
});

describe('a label ensured by a caller that can wait', () => {
  it('is not remembered as ensured when its create was refused through every wait, whatever its description says', async () => {
    const create = 'label create duplicate';
    const r = rig('o/ensure-words', [at(create, 3)]);
    const ensure = () =>
      ensureLabelWaiting(r.ctx, 'duplicate', 'ededed', 'The report already exists');
    expect(await ensure().catch((thrown) => thrown)).toBeInstanceOf(RateLimitWaitExhausted);
    await ensure();
    await ensure();
    expect(r.trace).toEqual([refused(create), refused(create), refused(create), create]);
  });
});

describe('a dead letter lifted by a caller that can wait', () => {
  it('answers what came off', async () => {
    const r = rig('o/lift-answer', [at('issue edit 7 --remove-label loop/dlq', 1)]);
    expect(await liftDlqWaiting(r.ctx, 7, HELD)).toEqual(['loop/dlq', 'loop/dlq: landing']);
  });
});

describe('a close made by a caller that can wait', () => {
  const view = 'issue view 7 state,comments';
  const comment = 'issue comment 7';
  const close = 'issue close 7 --reason completed';
  const closedAt = 'issue view 7 closedAt';
  const reads = { [view]: OPEN_THREAD, [closedAt]: '2026-12-26T10:00:00Z' };
  const told = () => {
    const events: CloseEvent[] = [];
    return { events, onClosed: async (event: CloseEvent) => void events.push(event) };
  };

  it('tells the driver once, with the time read back, after waiting at every step', async () => {
    const { events, onClosed } = told();
    const faults = [view, comment, close, closedAt].map((step) => at(step, 1));
    const r = rig('o/close-told', faults, reads, { onClosed });
    await closeIssueWaiting(r.ctx, 7, 'Already fixed.', CLOSE);
    expect(taken(r.trace)).toEqual([view, comment, close, closedAt]);
    expect(events).toEqual([{ ...CLOSE, issue: 7, closedAt: '2026-12-26T10:00:00Z' }]);
    expect(r.gh.elapsed).toBe(4 * 60_000);
  });

  it('does not tell the driver of a close a refusal ended, at any step, the read-back included', async () => {
    for (const [i, step] of [view, comment, close, closedAt].entries()) {
      const { events, onClosed } = told();
      const r = rig(`o/close-untold-${i}`, [at(step, 3)], reads, { onClosed });
      const error = await closeIssueWaiting(r.ctx, 7, 'Already fixed.', CLOSE).catch((e) => e);
      expect([step, error instanceof RateLimitWaitExhausted]).toEqual([step, true]);
      expect(events).toEqual([]);
    }
  });

  it('does not take a thread it was refused for one with no announcement: nothing is posted', async () => {
    const r = rig('o/close-unread', [at(view, Number.POSITIVE_INFINITY)], reads);
    const error = await closeIssueWaiting(r.ctx, 7, 'Already fixed.', CLOSE).catch((e) => e);
    expect(error).toBeInstanceOf(RateLimitWaitExhausted);
    expect(taken(r.trace)).toEqual([]);
  });

  it('finishes an announcement it reads after a refusal, and posts no second one', async () => {
    const announced = JSON.stringify({
      state: 'OPEN',
      comments: [
        {
          author: { login: 'loop-bot' },
          body: `${closeMarker('already-fixed', 'worker')}\nAlready fixed.`,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    const r = rig('o/close-pending', [at(view, 2), at(close, 2)], { ...reads, [view]: announced });
    await closeIssueWaiting(r.ctx, 7, 'Already fixed.', CLOSE);
    expect(taken(r.trace)).toEqual([view, close, closedAt]);
  });

  it("logs a throw of the driver's, and does not pass it on", async () => {
    const r = rig('o/close-throws', [at(close, 1)], reads, {
      onClosed: async () => {
        throw new Error('the board is down');
      },
    });
    await closeIssueWaiting(r.ctx, 7, 'Already fixed.', CLOSE);
    expect(r.logged.at(-1)).toBe('  onClosed for #7 threw: the board is down');
  });

  it('tells the driver nothing in a dry run, and asks gh nothing', async () => {
    const { events, onClosed } = told();
    const r = rig('o/close-dry', [], reads, { dryRun: true, onClosed });
    await closeIssueWaiting(r.ctx, 7, 'Already fixed.', CLOSE);
    expect(r.ctx.dryRunLog).toEqual(['comment on #7', 'close #7']);
    expect(r.trace).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe('the synchronous close, unchanged', () => {
  it('still reads a thread it was refused as one with no announcement, and throws the next refusal', async () => {
    const view = 'issue view 7 state,comments';
    const r = rig('o/close-sync', [at(view, 1), at('issue close 7 --reason completed', 1)], {
      [view]: OPEN_THREAD,
    });
    const error = await closeIssue(r.ctx, 7, 'Already fixed.', CLOSE).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(RateLimited);
    expect(r.trace).toEqual([
      refused(view),
      'issue comment 7',
      refused('issue close 7 --reason completed'),
    ]);
    expect(r.gh.elapsed).toBe(0);
  });
});

describe('a transition that waits on an injected tracker', () => {
  /** A fake tracker on a clock of its own; `refuse` picks the writes and views it refuses for rate. */
  function faked(repo: string, issue: Parameters<typeof fakeIssue>[1] = {}) {
    const io = new FakeTracker('loop-bot', [fakeIssue(7, issue)]);
    const clock = { elapsed: 0 };
    const refuse = { writes: (_description: string) => false, views: 0 };
    io.beforeWrite = (op) => {
      if (refuse.writes(op.description)) throw new RateLimited(`${op.argv.join(' ')}\n${QUICK}`);
    };
    const ctx = {
      botLogin: 'loop-bot',
      runId: 'host-1-1',
      dryRun: false,
      dryRunLog: [],
      project: { repo },
      log: () => {},
      sleep: async (ms: number) => {
        clock.elapsed += ms;
      },
      io: {
        write: (op: { description: string; argv: string[] }) => io.write(op),
        view: (n: number) => {
          if (refuse.views-- > 0) throw new RateLimited(`view ${n}\n${QUICK}`);
          return io.view(n);
        },
      },
    } as unknown as Context;
    const on = () => io.view(7)?.labels.map((l) => l.name);
    return { io, ctx, clock, refuse, on };
  }

  it('waits on a refused write and a refused view, and makes each write once', async () => {
    const f = faked('o/fake-waits', { labels: [{ name: 'loop/attempts: 2' }] });
    let refusals = 2;
    f.refuse.writes = (description) => /^mark #7/.test(description) && refusals-- > 0;
    expect(await recordCountWaiting(f.ctx, 'attempts', 7, 2)).toBe(3);
    expect(f.on()).toEqual(['loop/attempts: 3']);
    expect(f.clock.elapsed).toBe(ALL_WAITS);

    f.refuse.views = 1;
    await clearCountWaiting(f.ctx, 'attempts', 7);
    expect(f.on()).toEqual([]);
    expect(f.clock.elapsed).toBe(ALL_WAITS + 60_000);
    expect(f.io.writes.map((w) => w.description)).toEqual([
      'ensure label loop/attempts: 3 exists',
      'mark #7 at loop/attempts: 3',
      'clear loop/attempts: 2 on #7',
      'clear loop/attempts: 3 on #7',
    ]);
  });

  it('leaves a dead letter explained and not yet ejected when the label is refused through every wait', async () => {
    const f = faked('o/fake-exhausted', { labels: [{ name: 'loop/attempts: 3' }] });
    f.refuse.writes = (description) => /^send #7/.test(description);
    const error = await sendToDlqWaiting(f.ctx, 7, 'work', 'three failures').catch((e) => e);
    expect(error).toBeInstanceOf(RateLimitWaitExhausted);
    expect(error).not.toBeInstanceOf(RunStopping);
    expect(f.io.view(7)?.comments).toHaveLength(1);
    expect(f.on()).toEqual(['loop/attempts: 3']);
  });

  it('closes through a refused view, and tells the driver the time the tracker holds', async () => {
    const events: CloseEvent[] = [];
    const f = faked('o/fake-close');
    f.ctx.onClosed = async (event) => void events.push(event);
    f.refuse.views = 1;
    await closeIssueWaiting(f.ctx, 7, 'Already fixed.', CLOSE);
    expect(f.io.view(7)?.state).toBe('CLOSED');
    expect(f.io.view(7)?.comments).toHaveLength(1);
    expect(events.map((event) => event.closedAt)).toEqual([f.io.now]);
    expect(f.clock.elapsed).toBe(60_000);
  });
});
