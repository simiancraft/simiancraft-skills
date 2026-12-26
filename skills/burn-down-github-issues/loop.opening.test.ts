import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { topLevelFunction } from '../../test/source-shape.ts';
import { refillingPool } from '../fix-github-issue/lib/pool.ts';
import { beginStop, isStopping, RunStopping, resetStop } from '../fix-github-issue/lib/shell.ts';
import { createAdmission } from './lib/admission.ts';

afterEach(() => resetStop());

/**
 * The start of a run, exercised through loop.ts's own `main` body with its boundaries replaced, as
 * in lib/preflight.test.ts: a name `main` reads that is not given here fails the test rather than
 * reaching a tracker or starting a process. The pool and the admission are the real ones.
 *
 * The tracker is a list of fakes. Placement follows the loop's order: an open pull request is
 * Ready for review (E1), no size is the Inbox (A1), otherwise Ready (B1). A lane that works a card
 * closes it; the sizing stage sizes the Inbox.
 *
 * A fake with a `claim` carries that claim label from a run that died. As loop.ts's `placeBacklog`
 * does for a card with a claim label, the placement leaves it in the column its board card kept,
 * here Ready, and reads no pull request for it. The sweep clears the claim.
 */
type Fake = {
  number: number;
  size?: number;
  pull?: number;
  closed?: boolean;
  claim?: 'loop/working' | 'loop/carving';
};
type Issue = { number: number; title: string; labels: Array<{ name: string }> };
type Pull = { number: number; branch: string };
type Placement = Map<number, { lane: string; why: string; issue: Issue; pull?: Pull }>;

function run(
  fakes: Fake[],
  opts: {
    limit?: number;
    concurrency?: number;
    /** Resolved by the test to let the sweep finish; without it the sweep finishes at once. */
    sweepHeld?: Promise<void>;
    sweepThrows?: Error;
    /** Resolved by the test to let the lanes go on; without it a lane goes on at once. */
    lanesHeld?: Promise<void>;
    /** Leaves a worked card open and Ready, as a lane that settles without closing its issue does. */
    leaveOpen?: boolean;
  } = {},
) {
  const byNumber = new Map(fakes.map((f) => [f.number, f]));
  const events: string[] = [];
  const lines: string[] = [];
  /** When a lane on an issue starts and settles, for a test to wait on rather than sleep. */
  const moments = new Map<string, PromiseWithResolvers<void>>();
  const moment = (key: string) => {
    const known = moments.get(key) ?? Promise.withResolvers<void>();
    moments.set(key, known);
    return known;
  };
  const startOf = (n: number) => moment(`start ${n}`);
  const settleOf = (n: number) => moment(`settle ${n}`);
  const sweepBegan = Promise.withResolvers<void>();
  /** Each selection the run made, in order: `quiet`, or `aloud` when it may name what it left out. */
  const selections: string[] = [];
  /** The lane every placement the run made put each card in, in order. */
  const placements: Array<Record<number, string>> = [];
  let active = 0;
  let most = 0;
  const lane = async (what: string, n: number) => {
    events.push(`${what} #${n}`);
    startOf(n).resolve();
    most = Math.max(most, ++active);
    await opts.lanesHeld;
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    if (!opts.leaveOpen) (byNumber.get(n) as Fake).closed = true;
    events.push(`settled #${n}`);
    settleOf(n).resolve();
  };

  const allIssues = (): Issue[] =>
    [...byNumber.values()]
      .filter((f) => !f.closed)
      .map((f) => ({
        number: f.number,
        title: `issue ${f.number}`,
        labels: f.claim ? [{ name: f.claim }] : [],
      }));
  const placeBacklog = async (all: Issue[]): Promise<Placement> => {
    const placement: Placement = new Map();
    for (const issue of all) {
      const f = byNumber.get(issue.number) as Fake;
      const claim = issue.labels[0]?.name;
      if (claim) {
        placement.set(issue.number, { lane: 'B1', why: `it carries ${claim}`, issue });
        continue;
      }
      const lane = f.pull !== undefined ? 'E1' : f.size === undefined ? 'A1' : 'B1';
      placement.set(issue.number, {
        lane,
        why: lane,
        issue,
        pull: f.pull === undefined ? undefined : { number: f.pull, branch: `fix/x-${f.number}` },
      });
    }
    placements.push(Object.fromEntries([...placement].map(([n, { lane }]) => [n, lane])));
    return placement;
  };
  const selectCandidates = (
    placement: Placement,
    { quiet, handed }: { quiet?: boolean; handed?: ReadonlySet<number> } = {},
  ): Issue[] => {
    selections.push(quiet ? 'quiet' : 'aloud');
    return [...placement.values()]
      .filter(({ lane, issue }) => lane === 'B1' && !handed?.has(issue.number))
      .map(({ issue }) => issue)
      .sort((a, b) => a.number - b.number);
  };
  const selectResumable = (placement: Placement) =>
    [...placement.values()]
      .filter(({ lane, pull }) => lane === 'E1' && pull)
      .map(({ issue, pull }) => ({ issue, pull: pull as Pull }));
  const sizeTheWindow = async (placement: Placement): Promise<number[]> => {
    const inbox = [...placement.values()].filter(({ lane }) => lane === 'A1');
    events.push(`sized ${inbox.map(({ issue }) => `#${issue.number}`).join(' ') || 'nothing'}`);
    for (const { issue } of inbox) (byNumber.get(issue.number) as Fake).size = 3;
    return inbox.map(({ issue }) => issue.number);
  };

  const LIMIT = opts.limit ?? 100;
  const log = (line: string) => lines.push(line);
  const ADMISSION = createAdmission<Issue, Pull>({
    limit: LIMIT,
    appraiseLimit: 100,
    canAppraise: () => true,
    stopping: () => isStopping(),
    fetchBase: () => {},
    place: () => {
      events.push('refill placed the backlog');
      return placeBacklog(allIssues());
    },
    appraise: (placement) => sizeTheWindow(placement as Placement),
    select: (placement) => selectCandidates(placement as Placement, { quiet: true }),
    deadLetter: () => false,
    resumable: (lifted) => selectResumable(lifted as Placement),
    log,
  });

  const noop = () => {};
  const deps = {
    teeConsole: noop,
    join,
    RUN_DIR: '.',
    step: (line: string) => lines.push(line),
    PROJECT: { name: 'fixture' },
    log,
    ctx: {},
    BASE: 'main',
    REMOTE: 'origin',
    CONFIG: {
      ageDays: 30,
      autoMerge: 'never',
      skipLabels: [],
      maxReviewRounds: 3,
      maxWorkerAttempts: 3,
      maxAppraiseAttempts: 3,
      carve: { maxCarveAttempts: 3 },
    },
    MAX_POINTS: 5,
    SEATING: { picks: [] },
    SEATS: { confirmer: { engine: 'b' } },
    DRY_RUN: false,
    reportPreflight: noop,
    claimLock: (_ctx: unknown, name: string) => () => events.push(`${name} released`),
    startPulse: () => noop,
    pulse: noop,
    SILENT: true,
    PULSE_MINUTES: 5,
    process: { pid: 1, on: noop },
    installStopHandler: noop,
    waitForBoard: async () => {},
    FLOOR_MODE: null,
    FLOOR: null,
    BOARD: null,
    walkTheFloorOnly: async () => 0,
    ensureLabels: noop,
    reconcile: noop,
    openPullRequestIssueRefs: () => [],
    repairDurableState: noop,
    reconcileMergedPullRequests: async () => {},
    agentCapMs: () => 0,
    ONLY: null,
    DELIBERATING_LABEL: 'loop/deliberating',
    deliberatingSince: () => null,
    holdInterruptedPanel: noop,
    place: noop,
    findStranded: () => [],
    resumeStranded: async () => {},
    sh: () => '',
    CONCURRENCY: opts.concurrency ?? 2,
    LIMIT,
    allIssues,
    placeBacklog,
    selectCandidates,
    selectResumable,
    sizeTheWindow,
    SKIP_APPRAISAL: false,
    SKIP_APPRAISAL_THIS_RUN: false,
    waitForGo: async () => {},
    holdForDispatch: async () => true,
    CARVING: {
      sweep: async (all: Issue[]) => {
        events.push(`sweep began over ${all.map((i) => `#${i.number}`).join(' ') || 'nothing'}`);
        sweepBegan.resolve();
        await opts.sweepHeld;
        if (opts.sweepThrows) throw opts.sweepThrows;
        // Every claim in this fixture is a dead run's, and the sweep clears it.
        for (const f of byNumber.values()) f.claim = undefined;
        events.push('sweep ended');
      },
    },
    ADMISSION,
    refillingPool,
    fixIssue: async (_ctx: unknown, issue: Issue) => {
      await lane('worked', issue.number);
      return { outcome: 'merged', reason: '' };
    },
    resumePull: ({ issue }: { issue: Issue }) => lane('resumed', issue.number),
    RunStopping,
    isStopping,
  };
  const source = readFileSync(join(import.meta.dir, 'loop.ts'), 'utf8');
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(
    topLevelFunction(source, 'async function main():'),
  );
  const done: Promise<void> = new Function(...Object.keys(deps), `${js}\nreturn main();`)(
    ...Object.values(deps),
  );
  return {
    done,
    events,
    lines,
    startOf,
    settleOf,
    sweepBegan: sweepBegan.promise,
    selections,
    placements,
    most: () => most,
    ADMISSION,
  };
}

const before = (events: string[], first: string, second: string) => {
  expect(events).toContain(first);
  expect(events).toContain(second);
  expect(events.indexOf(first)).toBeLessThan(events.indexOf(second));
};

describe('the start of a run', () => {
  it('works a card already Ready while the sweep is still running, and to the end of its lane', async () => {
    const sweep = Promise.withResolvers<void>();
    const lanes = Promise.withResolvers<void>();
    const r = run([{ number: 1, size: 3 }], {
      sweepHeld: sweep.promise,
      lanesHeld: lanes.promise,
    });
    // The lane is held until the sweep has begun, so no timer decides which is recorded first.
    await r.sweepBegan;
    lanes.resolve();
    await r.settleOf(1).promise;
    // The lane ran from start to settle beside a sweep that has not finished.
    expect(r.events).toEqual(['worked #1', 'sweep began over #1', 'settled #1']);
    sweep.resolve();
    await r.done;
    before(r.events, 'settled #1', 'sweep ended');
    expect(r.lines).toContain(
      'Working 1 issue(s) already Ready, 1 at a time, beside the sweep and the sizing stage; more join as those and the lanes settle',
    );
  });

  it('sweeps the backlog it read before any lane started', async () => {
    const r = run([{ number: 1, size: 3 }, { number: 2 }]);
    await r.done;
    expect(r.events).toContain('sweep began over #1 #2');
  });

  it('asks for no refill while the sweep and the sizing stage run, then one for the lanes that settled beside them', async () => {
    const sweep = Promise.withResolvers<void>();
    const r = run([{ number: 1, size: 3 }], { sweepHeld: sweep.promise });
    await r.settleOf(1).promise;
    // Long enough for the pool to have heard the settle and asked, had it been going to.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(r.events).not.toContain('refill placed the backlog');
    sweep.resolve();
    await r.done;
    before(r.events, 'sized nothing', 'refill placed the backlog');
  });

  it('works what the sizing stage left Ready once it is done, after a pull request with no driver', async () => {
    const sweep = Promise.withResolvers<void>();
    const r = run([{ number: 1, size: 3 }, { number: 2 }, { number: 3, size: 3, pull: 30 }], {
      sweepHeld: sweep.promise,
      concurrency: 1,
    });
    await r.startOf(1).promise;
    sweep.resolve();
    await r.done;
    expect(r.events.filter((e) => /^(worked|resumed|sized)/.test(e))).toEqual([
      'worked #1',
      'sized #2',
      'resumed #3',
      'worked #2',
    ]);
    expect(r.lines).toContain('Resuming 1 pull request(s) with no driver');
    expect(r.lines).toContain('#3 (PR #30)');
    expect(r.lines).toContain('Working 1 more issue(s) the sweep and the sizing stage left Ready');
    // One pool: the resume and the new lanes share the run's concurrency.
    expect(r.most()).toBe(1);
  });

  it('never runs more lanes than the concurrency, whichever batch they came from', async () => {
    const sweep = Promise.withResolvers<void>();
    const lanes = Promise.withResolvers<void>();
    const r = run(
      [
        { number: 1, size: 3 },
        { number: 2, size: 3 },
        { number: 3, size: 3 },
        { number: 4 },
        { number: 5 },
        { number: 6, size: 3, pull: 60 },
      ],
      { sweepHeld: sweep.promise, lanesHeld: lanes.promise, concurrency: 2 },
    );
    // Two lanes are held open together, so the count reaches the concurrency on any timing.
    await r.startOf(2).promise;
    lanes.resolve();
    sweep.resolve();
    await r.done;
    expect(r.events.filter((e) => e.startsWith('settled')).sort()).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => `settled #${n}`),
    );
    expect(r.most()).toBe(2);
  });

  it('does not take a card the first batch worked again, though the later placement still shows it Ready', async () => {
    const r = run([{ number: 1, size: 3 }], { leaveOpen: true });
    await r.done;
    expect(r.events.filter((e) => e.startsWith('worked'))).toEqual(['worked #1']);
    expect([...r.ADMISSION.dispatched]).toEqual([1]);
  });

  it('with nothing Ready at the start, sweeps and sizes first, then works what that made Ready', async () => {
    const r = run([{ number: 2 }]);
    await r.done;
    expect(r.events.filter((e) => !e.startsWith('refill'))).toEqual([
      'sweep began over #2',
      'sweep ended',
      'sized #2',
      'appraise.lock released',
      'worked #2',
      'settled #2',
      'loop.lock released',
    ]);
    expect(r.lines.some((line) => line.includes('already Ready'))).toBe(false);
    expect(r.lines.some((line) => line.startsWith('nothing in Ready'))).toBe(false);
  });

  it('counts the first batch against --limit before the second, and names what the limit left out', async () => {
    const r = run([{ number: 1, size: 3 }, { number: 2 }, { number: 3, size: 3, pull: 30 }], {
      limit: 2,
    });
    await r.done;
    expect(r.events.filter((e) => /^(worked|resumed)/.test(e))).toEqual([
      'worked #1',
      'resumed #3',
    ]);
    expect(r.lines).toContain("  #2 not selected: over this run's limit of 2 (--limit raises it)");

    const one = run(
      [
        { number: 1, size: 3 },
        { number: 3, size: 3, pull: 30 },
      ],
      { limit: 1 },
    );
    await one.done;
    expect(one.events.filter((e) => /^(worked|resumed)/.test(e))).toEqual(['worked #1']);
    expect(one.lines).toContain(
      "  #3 not resumed: over this run's limit of 1 (PR #30; --limit raises it)",
    );
  });

  it('cuts the first batch to --limit, and names the Ready card the limit left out', async () => {
    const r = run(
      [
        { number: 1, size: 3 },
        { number: 2, size: 3 },
      ],
      { limit: 1 },
    );
    await r.done;
    expect(r.events.filter((e) => e.startsWith('worked'))).toEqual(['worked #1']);
    expect(r.lines).toContain("  #2 not selected: over this run's limit of 1 (--limit raises it)");
  });

  it('starts no lane on a card carrying a claim label, though its card sits in Ready, and resumes its pull request once the sweep has cleared the claim', async () => {
    const sweep = Promise.withResolvers<void>();
    const lanes = Promise.withResolvers<void>();
    const r = run(
      [
        { number: 1, size: 3 },
        { number: 2, size: 3, pull: 20, claim: 'loop/working' },
      ],
      { sweepHeld: sweep.promise, lanesHeld: lanes.promise, concurrency: 2 },
    );
    await r.sweepBegan;
    // The first placement shows both cards in Ready, and the run has room for two lanes.
    expect(r.placements).toEqual([{ 1: 'B1', 2: 'B1' }]);
    lanes.resolve();
    await r.settleOf(1).promise;
    // Only the card with no claim started beside the sweep; the other took no lane and no hand-off.
    expect(r.events).toEqual(['worked #1', 'sweep began over #1 #2', 'settled #1']);
    expect([...r.ADMISSION.dispatched]).toEqual([1]);
    expect(r.lines).toContain(
      'Working 1 issue(s) already Ready, 1 at a time, beside the sweep and the sizing stage; more join as those and the lanes settle',
    );
    sweep.resolve();
    await r.done;
    // The placement after the sweep has the card in Ready for review, and its pull request is
    // resumed once; the issue is never begun as new work.
    expect(r.placements[1]).toEqual({ 2: 'E1' });
    expect(r.events.filter((e) => e.endsWith('#2') && !e.startsWith('sweep'))).toEqual([
      'resumed #2',
      'settled #2',
    ]);
    expect(r.lines).toContain('Resuming 1 pull request(s) with no driver');
    expect(r.lines).toContain('#2 (PR #20)');
  });

  it('spends none of --limit in the first batch on a card carrying a claim label', async () => {
    // #1 comes first in the selection's order, so a limit cut before the claim was looked at
    // would leave the first batch empty and the Ready card waiting for the sweep.
    const sweep = Promise.withResolvers<void>();
    const r = run(
      [
        { number: 1, size: 3, pull: 10, claim: 'loop/working' },
        { number: 2, size: 3 },
      ],
      { sweepHeld: sweep.promise, limit: 1 },
    );
    await r.sweepBegan;
    expect([...r.ADMISSION.dispatched]).toEqual([2]);
    sweep.resolve();
    await r.done;
    expect(r.events.filter((e) => /^(worked|resumed)/.test(e))).toEqual(['worked #2']);
    expect(r.lines).toContain(
      "  #1 not resumed: over this run's limit of 1 (PR #10; --limit raises it)",
    );
  });

  it('holds a card carrying loop/carving back the same way, and works it once the sweep has cleared the claim', async () => {
    const sweep = Promise.withResolvers<void>();
    const r = run([{ number: 1, size: 3, claim: 'loop/carving' }], { sweepHeld: sweep.promise });
    await r.sweepBegan;
    expect(r.placements).toEqual([{ 1: 'B1' }]);
    expect(r.events).toEqual(['sweep began over #1']);
    expect([...r.ADMISSION.dispatched]).toEqual([]);
    sweep.resolve();
    await r.done;
    before(r.events, 'sweep ended', 'worked #1');
    expect(r.events.filter((e) => e.startsWith('worked'))).toEqual(['worked #1']);
    expect(r.lines.some((line) => line.includes('already Ready'))).toBe(false);
    expect(r.lines).toContain('Working 1 more issue(s) the sweep and the sizing stage left Ready');
  });

  it('makes the first selection quietly, and the one after the sizing stage aloud', async () => {
    const r = run([{ number: 1, size: 3 }]);
    await r.done;
    // The refills that follow select quietly too; only the first two are the start's.
    expect(r.selections.slice(0, 2)).toEqual(['quiet', 'aloud']);
  });

  it('says nothing is Ready only when the whole run handed nothing to a worker', async () => {
    const empty = run([]);
    await empty.done;
    expect(empty.lines.filter((line) => line.startsWith('nothing in Ready'))).toHaveLength(1);
    expect(empty.events).toEqual([
      'sweep began over nothing',
      'sweep ended',
      'sized nothing',
      'appraise.lock released',
      'refill placed the backlog',
      'loop.lock released',
    ]);

    const worked = run([{ number: 1, size: 3 }]);
    await worked.done;
    expect(worked.lines.some((line) => line.startsWith('nothing in Ready'))).toBe(false);
  });
});

describe('a sweep that throws beside working lanes', () => {
  it('lets the work already handed out finish, admits nothing more, and ends the run on the error', async () => {
    const sweep = Promise.withResolvers<void>();
    const r = run([{ number: 1, size: 3 }, { number: 2, size: 3 }, { number: 3 }], {
      sweepHeld: sweep.promise,
      sweepThrows: new Error('tracker unreachable'),
      concurrency: 1,
    });
    await r.startOf(1).promise;
    sweep.resolve();
    expect(r.done).rejects.toThrow('tracker unreachable');
    await r.done.catch(() => {});
    // #2 was queued behind #1 at the start and still runs; #3 is never sized or worked.
    expect(r.events.filter((e) => /^(worked|sized|refill)/.test(e))).toEqual([
      'worked #1',
      'worked #2',
    ]);
    // The run finished in order (its lock released) before the error ended it.
    expect(r.events.at(-1)).toBe('loop.lock released');
    expect(r.lines).toContain(
      'the sweep and the sizing stage threw: tracker unreachable; the work already handed out finishes, nothing more is admitted, and the run ends on this error',
    );
    expect(r.lines.some((line) => line.startsWith('nothing in Ready'))).toBe(false);
  });

  it('takes a throw from a stopping sweep as the stop, not as a failure of the sweep', async () => {
    const said = (lines: string[]) =>
      lines.some((line) => line.startsWith('the sweep and the sizing stage threw'));

    // The sweep unwound on the stop itself.
    const unwound = Promise.withResolvers<void>();
    const stopped = run([{ number: 1, size: 3 }], {
      sweepHeld: unwound.promise,
      sweepThrows: new RunStopping('the run is stopping; not begun: the sweep'),
    });
    await stopped.settleOf(1).promise;
    unwound.resolve();
    await stopped.done;
    expect(said(stopped.lines)).toBe(false);
    expect(stopped.events.at(-1)).toBe('loop.lock released');

    // A call the signal killed under the sweep throws its own error; the run is stopping all the same.
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    const killed = Promise.withResolvers<void>();
    const signalled = run([{ number: 1, size: 3 }], {
      sweepHeld: killed.promise,
      sweepThrows: new Error('gh was killed by SIGINT'),
    });
    await signalled.sweepBegan;
    await signalled.settleOf(1).promise;
    beginStop();
    killed.resolve();
    await signalled.done.finally(() => quiet.mockRestore());
    expect(said(signalled.lines)).toBe(false);
    expect(signalled.events.at(-1)).toBe('loop.lock released');
  });

  it('ends a run that had nothing Ready on the error too, without calling it idle', async () => {
    const r = run([{ number: 3 }], { sweepThrows: new Error('tracker unreachable') });
    expect(r.done).rejects.toThrow('tracker unreachable');
    await r.done.catch(() => {});
    expect(r.events).toEqual(['sweep began over #3', 'loop.lock released']);
    expect(r.lines.some((line) => line.startsWith('nothing in Ready'))).toBe(false);
  });
});

describe('the selection made after the sizing stage', () => {
  /** loop.ts's own `selectCandidates`, with `--only` and the log given by the test. */
  const selection = (only: Set<number> | null) => {
    const lines: string[] = [];
    const deps = {
      ONLY: only,
      log: (line: string) => lines.push(line),
      reviewCount: () => 0,
      CONFIG: { maxReviewRounds: 3 },
      MAX_POINTS: 5,
      threadOf: () => null,
      refusal: () => null,
    };
    const source = readFileSync(join(import.meta.dir, 'loop.ts'), 'utf8');
    const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(
      topLevelFunction(source, 'function selectCandidates('),
    );
    const select: (
      placement: Map<number, { lane: string; why: string; issue: Issue }>,
      options?: { quiet?: boolean; handed?: ReadonlySet<number> },
    ) => Issue[] = new Function(...Object.keys(deps), `${js}\nreturn selectCandidates;`)(
      ...Object.values(deps),
    );
    return { select, lines };
  };
  const card = (
    number: number,
    lane: string,
    why = lane,
  ): [number, { lane: string; why: string; issue: Issue }] => [
    number,
    { lane, why, issue: { number, title: `issue ${number}`, labels: [] } },
  ];

  it('passes over a card this run already handed to a worker, whatever lane it is in now', () => {
    const { select, lines } = selection(null);
    const placement = new Map([card(1, 'B1'), card(2, 'B1'), card(3, 'D1')]);
    const handed = new Set([1, 3]);
    expect(select(placement, { handed }).map((issue) => issue.number)).toEqual([2]);
    expect(select(placement).map((issue) => issue.number)).toEqual([2, 1]);
    expect(lines).toEqual([]);
  });

  it('under --only, writes no line for a card the first batch is working or has closed', () => {
    const { select, lines } = selection(new Set([1, 2, 3, 4]));
    // #1 is being worked, #2 was merged and is gone from the placement, #3 waits, #4 never was open.
    const placement = new Map([card(1, 'D1', 'it carries loop/working'), card(3, 'A1', 'unsized')]);
    expect(select(placement, { handed: new Set([1, 2]) })).toEqual([]);
    expect(lines).toEqual([
      '  #3 not selected: it is in A1 (unsized)',
      '  #4 is not an open issue',
    ]);
  });

  it('under --only with nothing handed out, names every card it leaves, as before', () => {
    const { select, lines } = selection(new Set([1, 2]));
    expect(select(new Map([card(1, 'D1', 'it carries loop/working')]))).toEqual([]);
    expect(lines).toEqual([
      '  #1 not selected: it is in D1 (it carries loop/working)',
      '  #2 is not an open issue',
    ]);
  });
});
