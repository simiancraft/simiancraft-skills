import { lineFixture } from './line.fixture.ts';
import '../../../test/no-real-gh.preload.ts';
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { topLevelFunction } from '../../../test/source-shape.ts';
import { allOpenIssues } from '../../appraise-github-issues/lib/appraise.ts';
import { CARVE_DEFAULTS } from '../../carve-github-issue/lib/carve.ts';
import { claim, liveGate, trackerIo } from '../../carve-github-issue/lib/claims.ts';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import { readTree } from '../../carve-github-issue/lib/tree.ts';
import {
  ciEnvironmentChecks,
  ciEnvironmentNames,
  DEFAULT_STUCK_CHECK_MINUTES,
} from '../../fix-github-issue/lib/config.ts';
import type { Context } from '../../fix-github-issue/lib/context.ts';
import {
  approvedComment,
  boundaryWaived,
  standingApproval,
} from '../../fix-github-issue/lib/land.ts';
import { keepsOut } from '../../fix-github-issue/lib/lane.ts';
import type { Issue } from '../../fix-github-issue/lib/pipeline.ts';
import { awaitGreenChecks, move, recordThrow } from '../../fix-github-issue/lib/pipeline.ts';
import { judgeLane } from '../../fix-github-issue/lib/resume.ts';
import {
  RunStopping,
  readThroughOutage,
  stoppableSleep,
  TRANSPORT_WINDOW_MS,
  TransportFailure,
} from '../../fix-github-issue/lib/shell.ts';
import { staleStop } from '../../fix-github-issue/lib/stale-stop.fixture.ts';
import { placeByFacts } from './board-writer.ts';
import { Carving, type CarvingDeps } from './carving.ts';
import { LANES } from './lanes.ts';
import { Card, fire, laneKey, laneState, successors } from './simulate.ts';

const scratch = mkdtempSync(join(tmpdir(), 'pressure-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const bot = 'loop-bot';
const noop = () => {};
function context(io: FakeTracker): Context {
  return {
    botLogin: bot,
    runId: 'review-host-1-1',
    dryRun: false,
    dryRunLog: [],
    io,
    repoRoot: scratch,
    invokeRoot: scratch,
    runDir: join(scratch, 'runs'),
    promptsDirs: [],
    project: { repo: 'o/r', baseBranch: 'main', remote: 'origin', worktreeRoot: '../wt' },
    knobs: {
      checks: 'required',
      checksTimeoutMinutes: 10,
      maxWorkerAttempts: 3,
      pointScale: [1, 2, 3, 5, 8],
    },
    seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
    log: noop,
    step: noop,
  } as unknown as Context;
}
function driver(io: FakeTracker, lanes: string[], overrides: Partial<CarvingDeps['knobs']> = {}) {
  const ctx = context(io);
  ctx.onLane = (e) => lanes.push(e.lane);
  return new Carving({
    ctx,
    knobs: {
      ...CARVE_DEFAULTS,
      ceiling: 2,
      callbacksDir: join(scratch, 'absent'),
      seats: { carver: { engine: 'fixture' }, confirmer: { engine: 'fixture2' } },
      ...overrides,
    },
    appraisal: {
      seats: { appraiser: { engine: 'fixture' }, confirmer: { engine: 'fixture2' } },
      confirmCloses: true,
      skipLabels: [],
      maxAppraiseAttempts: 1,
      sizeCallbackTimeoutMinutes: 1,
    },
    only: null,
    ageDays: 100,
    mark: (_n, _t, lane) => lanes.push(lane),
    log: noop,
  });
}

// All facts below come from this card's branch, tracker, counters, and check observations.
class World {
  base: string[][] = [];
  head = 0;
  pr: 'none' | 'ready' | 'draft' = 'ready';
  verdict: 'none' | 'merge' | 'reject' = 'none';
  result = 'fixed';
  workerClose = false;
  check = 'green';
  smokeExit = 0;
  hold = '';
  attempts = 0;
  refreshes = 0;
  redrives = 0;
  decision = '';
  resuming = false;
  incoming() {
    return this.base.slice(this.head).flat();
  }
  facts = (g: string): boolean => {
    switch (g) {
      case 'behindBase':
        return this.head < this.base.length;
      case 'resuming':
        return this.resuming;
      case 'prExists':
        return this.pr !== 'none';
      case 'noOpenPr':
        return this.pr === 'none';
      case 'draftPr':
        return this.pr === 'draft';
      case 'readyPr':
        return this.pr === 'ready';
      case 'standingVerdictMerge':
        return this.verdict === 'merge';
      case 'standingVerdictRejection':
        return this.verdict === 'reject';
      case 'noVerdictYet':
        return this.verdict === 'none';
      case 'movementOutsideClosure':
        return !this.incoming().some((f) => ['leaf.ts', 'shared.ts', 'bun.lock'].includes(f));
      case 'netChangeIntact':
        return !this.incoming().includes('leaf.ts');
      case 'refreshesUnderCap':
        return this.refreshes < 2;
      case 'attemptsUnderCap':
        return this.attempts < 3;
      case 'reviewRoundsUnderCap':
        return true;
      case 'redrivesUnderCap':
        return this.redrives < 3;
      case 'appraisalsUnderCap':
        return this.attempts < 3;
      case 'closeByWorker':
        return this.workerClose;
      case 'checksGreen':
        return this.check === 'green';
      case 'smokePassed':
        return this.smokeExit === 0;
      case 'smokeConfigured':
        return true;
      case 'holdIsNeedsHuman':
        return this.hold === 'needs-human';
      case 'holdIsNeedsDecision':
        return this.hold === 'needs-decision';
      case 'holdIsParked':
        return this.hold === 'parked';
      case 'verdictIsClose':
        return this.result === 'close';
      case 'verdictFixed':
        return this.result === 'fixed';
      case 'verdictNeedsHuman':
        return this.result === 'needs-human';
      case 'verdictNeedsDecision':
        return this.result === 'needs-decision';
      case 'verdictOutOfBandOverCeiling':
        return this.result === 'out-of-band';
      case 'decisionRetry':
        return this.decision === 'retry';
      case 'decisionRerunReviewer':
        return this.decision === 'rerun-reviewer';
      case 'decisionDesignObjection':
        return this.decision === 'design';
      case 'sizedWithinCeiling':
        return true;
      default:
        return false;
    }
  };
}

describe('placement of a work-whole issue', () => {
  it('is Ready at any size once the knife judged it one piece', () => {
    expect(
      placeByFacts({
        state: 'OPEN',
        labels: ['size: 8', 'loop/work-whole'],
        pulls: [],
        points: 8,
        ceiling: 2,
      }).lane,
    ).toBe('B1');
    expect(
      placeByFacts({ state: 'OPEN', labels: ['size: 8'], pulls: [], points: 8, ceiling: 2 }).lane,
    ).toBe('C1');
  });
});

describe('interpreter combinations', () => {
  for (const initial of ['E1', 'D3']) {
    it(`${initial}: resume conflicts into landing DLQ`, () => {
      const w = new World();
      w.base.push(['leaf.ts']);
      const c = new Card('resume', laneState(initial));
      c.send('RESUMED', w.facts).send('CONFLICT', w.facts);
      expect(c.lane).toBe('Q5');
    });
    for (const terminal of ['close', 'needs-human', 'needs-decision', 'out-of-band']) {
      it(`${initial}: resumed proof reports ${terminal}`, () => {
        const w = new World();
        w.result = terminal;
        const c = new Card('resume', laneState(initial));
        c.send('RESUMED', w.facts).send('WORKER_VERDICT', w.facts);
        expect(c.lane).toBe(
          { close: 'A3', 'needs-human': 'H2', 'needs-decision': 'H1', 'out-of-band': 'C1' }[
            terminal
          ]!,
        );
      });
    }
  }
  for (const lane of ['H3', 'Q3', 'Q4', 'Q5'])
    for (const pr of ['none', 'ready', 'draft'] as const) {
      it(`${lane}: a human redrive with spent refresh budget and ${pr} PR`, () => {
        const w = new World();
        w.refreshes = 2;
        w.pr = pr;
        w.verdict = 'reject';
        w.base.push(['shared.ts']);
        const c = new Card('redrive', laneState(lane));
        c.send('REDRIVEN', w.facts);
        if (pr === 'none') expect(c.lane).toBe('B1');
        else {
          expect(c.lane).toBe('F2');
          w.head = w.base.length;
          c.send('CAUGHT_UP', w.facts);
          expect(c.lane).toBe('D4');
        }
      });
    }
  it('A revokes B approval while B is in Smoke', () => {
    const w = new World();
    w.verdict = 'merge';
    const b = new Card('B', laneState('F3'));
    b.send('CHECKS', w.facts);
    expect(b.lane).toBe('F4');
    w.base.push(['shared.ts']);
    b.send('SMOKE', w.facts);
    expect(b.lane).toBe('F2');
    const old = w.facts('movementOutsideClosure');
    w.head = w.base.length;
    // CAUGHT_UP describes the completed merge, including the overlap measured before it.
    b.send('CAUGHT_UP', (g) => (g === 'movementOutsideClosure' ? old : w.facts(g)));
    expect(b.lane).toBe('E1');
  });
  it('a human hold in F2 makes the later catch-up completion inert', () => {
    const w = new World();
    w.hold = 'needs-human';
    const c = new Card('held', laneState('F2'));
    c.send('HOLD_ADDED_BY_PERSON', w.facts);
    expect(c.lane).toBe('H2');
    expect(fire(c.state, 'CAUGHT_UP', w.facts)).toBeNull();
  });
  for (const pr of ['none', 'ready'] as const)
    for (const attempts of [1, 3]) {
      it(`worker close confirmer failure, PR=${pr}, attempts=${attempts}`, () => {
        const w = new World();
        w.workerClose = true;
        w.pr = pr;
        w.attempts = attempts;
        expect(laneKey(fire(laneState('A3'), 'AGENT_FAILED', w.facts)!.state)).toBe(
          pr === 'none' && attempts < 3 ? 'B1' : 'Q3',
        );
      });
    }
  it('a failed triage stays stopped, including its entry actions', () => {
    const restarted: string[] = [];
    for (const lane of ['Q1', 'Q2', 'Q3', 'Q4', 'Q5']) {
      const c = new Card('triage', laneState(lane));
      const w = new World();
      for (let n = 0; n < 3; n++) {
        const r = fire(c.state, 'AGENT_FAILED', w.facts)!;
        expect(laneKey(r.state)).toBe(lane);
        if (r.actions.slice(r.actions.indexOf('stopTriage') + 1).includes('runTriage'))
          restarted.push(lane);
        c.state = r.state;
      }
    }
    expect(restarted).toEqual([]);
  });
  it('Q4 automatic retry cannot start a stale revision', () => {
    const w = new World();
    w.decision = 'retry';
    w.verdict = 'reject';
    w.base.push(['shared.ts']);
    expect(fire(laneState('Q4'), 'TRIAGED', w.facts)!.actions).not.toContain('runWorkerRevision');
  });
  it('the original unrestricted stale-Merging predicate still finds no entry in this chart', () => {
    const w = new World();
    w.base.push(['shared.ts']);
    for (const l of LANES)
      for (const event of ['CHECKS', 'SMOKE', 'FRONT_OF_QUEUE', 'TRIAGED', 'RESUMED', 'REDRIVEN']) {
        const r = fire(l.state, event, w.facts);
        if (r) expect(laneKey(r.state)).not.toBe('F5');
      }
  });
});

describe('tracker and checks pressure', () => {
  it('checks registering after the grace period still must be observed', async () => {
    let clock = 0;
    const ctx = context(new FakeTracker(bot));
    const io = {
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
      read: () =>
        JSON.stringify({
          headRefOid: 'h',
          statusCheckRollup: clock >= 120_000 ? [{ name: 'ci', conclusion: 'FAILURE' }] : [],
        }),
    };
    const result = await awaitGreenChecks(ctx, 1, noop, { sha: 'h' }, io);
    console.log(`late CI: result=${result}, elapsed=${clock}`);
    expect(result).not.toBeNull();
  });
  it('one fast green check cannot conceal a second scheduled check', async () => {
    let clock = 0;
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.checks = 'required';
    const scheduled = [
      { name: 'lint', conclusion: 'SUCCESS' },
      { name: 'integration', conclusion: 'FAILURE' },
    ];
    const io = {
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
      read: () =>
        JSON.stringify({
          headRefOid: 'h',
          statusCheckRollup: clock >= 30_000 ? scheduled : scheduled.slice(0, 1),
        }),
    };
    expect(await awaitGreenChecks(ctx, 1, noop, { sha: 'h' }, io)).not.toBeNull();
  });
  it('auto registration wait respects the configured timeout', async () => {
    let clock = 0;
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.checksTimeoutMinutes = 0.5;
    const io = {
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
      read: () => JSON.stringify({ headRefOid: 'h', statusCheckRollup: [] }),
    };
    await awaitGreenChecks(ctx, 1, noop, { sha: 'h' }, io);
    expect(clock).toBeLessThanOrEqual(30_000);
  });
  it('legacy foreign claims block acquisition; renewals preserve the acquisition token', async () => {
    const io = new FakeTracker(bot, [fakeIssue(1)]);
    const ctx = context(io);
    io.comment(
      1,
      bot,
      '<!-- carve-claim kind=working run=foreign-host-7-7 at=2026-01-01T00:00:00Z expires=2999-01-01T00:00:00Z -->',
    );
    expect(await claim(ctx, io, 1, 'working')).toBe('busy');
    io.comment(1, bot, '<!-- carve-unclaim kind=working run=foreign-host-7-7 -->');
    const h = await claim(ctx, io, 1, 'working');
    if (h === 'busy') throw new Error('claim should win');
    const token = readTree(ctx, 1, io).claims.find((c) => c.commentId === h.commentId)!.token;
    h.renew();
    expect(readTree(ctx, 1, io).claims.find((c) => c.commentId === h.commentId)!.token).toBe(token);
    expect(token).not.toBeNull();
    h.release();
  });
  function interrupted() {
    const io = new FakeTracker(bot, [
      fakeIssue(10, { labels: [{ name: 'size: 8' }], subIssues: [11] }),
      fakeIssue(11, { parentNumber: 10 }),
    ]);
    io.comment(
      10,
      bot,
      '<!-- carve-handoff verdict=indivisible gen=0 -->\n```json\n' +
        JSON.stringify({
          verdict: 'indivisible',
          deadLetter: true,
          reason: 'disagreement cap',
          affected: [],
          pauseSet: [11],
          opinions: [],
        }) +
        '\n```',
    );
    return io;
  }
  it('an interrupted carve DLQ returns to Q2 on the board', async () => {
    const io = interrupted();
    const lanes: string[] = [];
    await driver(io, lanes).revisit(10, 'resume interrupted hand-off');
    expect(io.view(10)!.labels.map((l) => l.name)).toContain('loop/dlq: carve');
    expect(lanes.at(-1)).toBe('Q2');
  });
  it('an interrupted carve DLQ preserves its announced pause set', async () => {
    const io = interrupted();
    await driver(io, []).revisit(10, 'resume interrupted hand-off');
    expect(io.view(11)!.labels.map((l) => l.name)).toContain('loop/paused');
  });
  it('a released trunk appraisal throw is counted and settled at the cap', async () => {
    const io = new FakeTracker(bot, [fakeIssue(10, { labels: [{ name: 'loop/released' }] })]);
    const lanes: string[] = [];
    // An absent prompt is a real setup failure, before any fixture process is started.
    await expect(driver(io, lanes).releaseAppraisal(10)).rejects.toThrow();
    expect(io.view(10)!.labels.map((l) => l.name)).toContain('loop/dlq: appraisal');
    expect(lanes.at(-1)).toBe('Q1');
  });
});

// Actual private functions are evaluated in memory with explicit fake dependencies. No import
// of loop.ts, subprocess, source edit, or live tracker is involved.
function loadFunctions(
  path: string,
  names: string[],
  deps: Record<string, unknown>,
  prefix = '',
  // biome-ignore lint/suspicious/noExplicitAny: functions built from source text have no static type; each test names the ones it calls.
): any {
  // Every settlement asks whether the run is stopping and whether its lease stands; here neither is in doubt.
  deps = {
    preserveLaneWork: () => true,
    retireLane: () => {},
    keepsOut: () => false,
    lockLane: () => {},
    unlockLane: () => {},
    isStopping: () => false,
    RunStopping: class extends Error {},
    TransportFailure: class extends Error {},
    readThroughOutage: async (read: () => unknown) => read(),
    leaseLost: () => false,
    LeaseLostError: class extends Error {},
    holdLease: () => {},
    isFinishing: () => false,
    yieldToStop: async () => {},
    finishDespiteStop: (record: () => unknown) => record(),
    loopNote: (body: string) => body,
    pipelineSeat: (ctx: { seats: Record<string, unknown> }, role: string) => ctx.seats[role],
    seatMaker: () => 'openai',
    recordCodedBy: () => {},
    ...deps,
  };
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const parts = names.map((name) => {
    const match = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm').exec(source);
    if (!match) throw new Error(`missing ${name}`);
    return topLevelFunction(source, match[0]).replace(/^export /, '');
  });
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(prefix + parts.join('\n'));
  return new Function(...Object.keys(deps), `${js}\nreturn {${names.join(',')}};`)(
    ...Object.values(deps),
  );
}
describe('private failure routing, loaded in memory', () => {
  it('backlog placement waits for every board write before returning', async () => {
    let release!: () => void;
    let waiting = false;
    let returned = false;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = loadFunctions('../loop.ts', ['placeBacklog'], {
      BOARD: {
        snapshot: () => new Map(),
        settled: () => {
          waiting = true;
          return pending;
        },
      },
      CONFIG: { ageDays: 100 },
      ONLY: null,
      ctx: {},
      sh: () => '[]',
      mergedPullRequests: () => [],
      log: noop,
      DRY_RUN: false,
    });
    const result = api.placeBacklog([]).then(() => {
      returned = true;
    });
    await Bun.sleep(0);
    expect(waiting).toBe(true);
    expect(returned).toBe(false);
    release();
    await result;
    expect(returned).toBe(true);
  });

  it('backlog placement logs a board read that rejects, and still places', async () => {
    const logged: string[] = [];
    const api = loadFunctions('../loop.ts', ['placeBacklog'], {
      BOARD: {
        snapshot: () => Promise.reject(new Error('gh api graphql -f: no route')),
        settled: async () => {},
      },
      CONFIG: { ageDays: 100 },
      ONLY: null,
      ctx: {},
      sh: () => '[]',
      mergedPullRequests: () => [],
      log: (message: string) => logged.push(message),
      DRY_RUN: false,
    });
    await api.placeBacklog([]);
    expect(logged[0]).toBe(
      'board: could not read the cards: gh api graphql -f: no route; the placement is computed but not written',
    );
    expect(logged).toContain(
      'board: 0 card(s) placed by their facts, 0 already where the facts put them',
    );
  });

  it('an unreadable objection is unknown, not evidence that nobody objected', () => {
    const api = loadFunctions('../loop.ts', ['lastObjection'], {
      ctx: { botLogin: bot },
      sh: () => {
        throw new Error('tracker unavailable');
      },
    });
    expect(() => api.lastObjection(1, 7)).toThrow();
  });
  it('placement from tracker honors a live foreign claim', () => {
    const io = new FakeTracker(bot, [fakeIssue(1, { labels: [{ name: 'size: 1' }] })]);
    const ctx = context(io);
    io.comment(
      1,
      bot,
      '<!-- carve-claim kind=working run=foreign-host-7-7 at=2026-01-01T00:00:00Z expires=2999-01-01T00:00:00Z -->',
    );
    const placements: string[] = [];
    const api = loadFunctions('../loop.ts', ['placeFromTracker'], {
      DRY_RUN: false,
      ctx,
      trackerIo: () => io,
      readTree,
      placeByFacts,
      pullsNaming: () => [],
      pointsFromLabels: () => 1,
      MAX_POINTS: 2,
      place: (_n: unknown, _t: unknown, l: string) => placements.push(l),
      log: noop,
    });
    api.placeFromTracker(1, 'issue', 'claim appeared');
    expect(placements).toEqual(['W3']);
  });
  it('lastLane cannot mix the same issue number across repository contexts', () => {
    const routes: string[] = [];
    const api = loadFunctions(
      '../../fix-github-issue/lib/pipeline.ts',
      ['phaseOfLane', 'move', 'recordThrow'],
      {
        deadLetter: (_ctx: unknown, _issue: unknown, phase: string) => {
          routes.push(phase);
          return { outcome: 'dlq' };
        },
        openPullFor: () => 7,
        countFailure: () => {
          throw new Error('unexpected counter');
        },
      },
      'const lastLane = new Map();\n' +
        readFileSync(
          new URL('../../fix-github-issue/lib/pipeline.ts', import.meta.url),
          'utf8',
        ).match(/^const laneKeyOf = [\s\S]*?;$/m)![0] +
        '\n',
    );
    const a = { project: { repo: 'a/r' } };
    const b = { project: { repo: 'b/r' } };
    const issue = { number: 1 };
    api.move(a, issue, 'F3');
    api.move(b, issue, 'E2');
    api.recordThrow(a, issue, new Error('checks read'), noop, 7);
    expect(routes).toEqual(['landing']);
  });
  it('a worker that crashes after opening a PR cannot be returned to Ready', async () => {
    const remote = { pr: 7 };
    let actual: string | undefined;
    const api = loadFunctions('../../fix-github-issue/lib/pipeline.ts', ['workIssue'], {
      runWorker: async () => ({ verdict: 'failed', reason: 'process exited 1' }),
      countFailure: (
        _ctx: unknown,
        _issue: unknown,
        _reason: unknown,
        _say: unknown,
        pr?: number,
      ) => {
        actual = pr ? 'Q3' : 'B1';
        return { outcome: 'failed' };
      },
      openPullFor: () => remote.pr,
    });
    await api.workIssue({}, { number: 1 }, '/fake', 2, 2, noop);
    expect(actual).toBe('Q3');
  });
  it('dirty ready-for-review work has an enabled chart route to its runtime DLQ', async () => {
    const api = loadFunctions('../../fix-github-issue/lib/pipeline.ts', ['review'], {
      isDraft: () => false,
      dirtyPaths: () => ['uncommitted.ts'],
    });
    const result = await api.review({}, { number: 1 }, 7, '/fake', noop, 1);
    expect(result.dlq).toBe('work');
    expect(successors(laneState('E1'), { ownEventsOnly: true }).has(laneState('Q3'))).toBe(true);
  });
});

describe('incomplete observations are not permission', () => {
  for (const suites of ['unreadable', 'zero-runs', 'late-suite'] as const) {
    it(`does not outrun the integration job when suites are ${suites}`, async () => {
      let clock = 0;
      const ctx = context(new FakeTracker(bot));
      const io = {
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
        read: (argv: string[]) => {
          if (argv[1] === 'api') {
            if (suites === 'unreadable') throw new Error('suite read unavailable');
            // Execute the filter requested by the production function on a modeled suite.
            const suite = { status: 'queued', latest_check_runs_count: 0 };
            if (suites === 'late-suite') return '0';
            const excludesEmpty = argv.at(-1)!.includes('.latest_check_runs_count > 0');
            return String(
              suite.status !== 'completed' && (!excludesEmpty || suite.latest_check_runs_count > 0)
                ? 1
                : 0,
            );
          }
          return JSON.stringify({
            headRefOid: 'h',
            statusCheckRollup: [
              { name: 'lint', conclusion: 'SUCCESS' },
              ...(clock >= 60_000 ? [{ name: 'integration', conclusion: 'FAILURE' }] : []),
            ],
          });
        },
      };
      const result = await awaitGreenChecks(ctx, 1, noop, { sha: 'h' }, io);

      expect(result).not.toBeNull();
    });
  }
  it('does not exceed a fractional timeout by rounding the final wait up', async () => {
    let clock = 0;
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.checksTimeoutMinutes = 0.501;
    await awaitGreenChecks(
      ctx,
      1,
      noop,
      { sha: 'h' },
      {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        read: () => JSON.stringify({ headRefOid: 'h', statusCheckRollup: [] }),
      },
    );
    expect(clock).toBeLessThanOrEqual(30_060);
  });
  it('keeps a card in place when its PR list cannot be read', () => {
    const io = new FakeTracker(bot, [fakeIssue(1, { labels: [{ name: 'size: 1' }] })]);
    const placements: string[] = [];
    const api = loadFunctions('../loop.ts', ['placeFromTracker', 'pullsNaming'], {
      DRY_RUN: false,
      ctx: context(io),
      trackerIo: () => io,
      readTree,
      placeByFacts,
      sh: () => {
        throw new Error('PR list unavailable');
      },
      pointsFromLabels: () => 1,
      MAX_POINTS: 2,
      place: (_n: unknown, _t: unknown, lane: string) => placements.push(lane),
      log: noop,
    });
    api.placeFromTracker(1, 'existing PR', 'changed while appraising');
    expect(placements).toEqual([]);
  });
});

describe('runtime moves and settlement', () => {
  const pipeline = '../../fix-github-issue/lib/pipeline.ts';
  const legal = (a: string, b: string) =>
    a === b || successors(laneState(a), { ownEventsOnly: true }).has(laneState(b));
  for (const initial of ['E1', 'D3'])
    it(`a resumed ${initial} card with a historical objection has a chart route to its revision`, async () => {
      let lane = initial;
      const edges: string[] = [];
      const api = loadFunctions(pipeline, ['redriveIssue'], {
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
        sh: () => 'h',
        catchUp: () => null,
        runWorker: async (
          _c: unknown,
          _i: unknown,
          _cwd: unknown,
          _max: unknown,
          _feedback: unknown,
          reproof: boolean,
        ) => {
          const next = reproof ? 'D2' : 'D4';
          if (!legal(lane, next)) edges.push(`${lane}->${next}`);
          lane = next;
          return { verdict: 'failed', reason: 'stop after recording the seat' };
        },
        countFailure: () => ({ outcome: 'dlq' }),
        removeWorktree: noop,
      });
      await api.redriveIssue(
        context(new FakeTracker(bot)),
        { number: 1, title: 'issue' },
        { number: 7, branch: 'fix-1' },
        'An old bot park comment from before this PR',
      );
      expect(edges).toEqual([]);
    });
  it('a stale rejection at the last review round has a legal DLQ edge', async () => {
    let lane = 'E1';
    const edges: string[] = [];
    const move = (_ctx: unknown, _issue: unknown, next: string) => {
      if (!legal(lane, next)) edges.push(`${lane}->${next}`);
      lane = next;
    };
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.maxReviewRounds = 3;
    const api = loadFunctions(pipeline, ['reviewAndLand', 'provedBeneath'], {
      reviewCount: () => 2,
      sh: () => 'h',
      catchUp: () => null,
      move,
      review: async () => {
        move(null, null, 'E2');
        return { review: { decision: 'block', blocking: ['fix defect'] }, reviewedSha: 'h' };
      },
      serializePullMaster: (_ctx: unknown, _issue: unknown, _say: unknown, action: () => unknown) =>
        action(),
      land: async () => {
        move(null, null, 'F2');
        return 'revise';
      },
      recordReview: () => 3,
      deadLetter: (_ctx: unknown, _issue: unknown, phase: string) => {
        move(null, null, phase === 'review' ? 'Q4' : 'Q5');
        return { outcome: 'dlq' };
      },
    });
    await api.reviewAndLand(ctx, { number: 1, labels: [] }, '/fake', { pr: 7 }, 2, noop);
    expect(edges).toEqual([]);
  });
  it('a base that moved into the work at the merge gate sends the proof back to be reacquired', async () => {
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.maxReviewRounds = 3;
    const reproofs: boolean[] = [];
    let landings = 0;
    const api = loadFunctions(pipeline, ['reviewAndLand', 'provedBeneath'], {
      reviewCount: () => 0,
      sh: () => 'h',
      catchUp: () => null,
      move: noop,
      mutate: noop,
      MAX_BASE_REFRESHES: 3,
      review: async () => ({ review: { decision: 'merge', blocking: [] }, reviewedSha: 'h' }),
      serializePullMaster: (_ctx: unknown, _issue: unknown, _say: unknown, action: () => unknown) =>
        action(),
      land: async () =>
        landings++ === 0
          ? { reproof: { before: 'a', after: 'b', overlap: ['src/x.ts'], netChangeIntact: true } }
          : 'merged',
      runWorker: async (
        _c: unknown,
        _i: unknown,
        _cwd: unknown,
        _max: unknown,
        _feedback: unknown,
        reproof: boolean,
      ) => {
        reproofs.push(reproof);
        return { verdict: 'fixed', pr: 7, reason: 'proof reacquired' };
      },
      settleTerminalVerdict: async () => null,
    });
    const result = await api.reviewAndLand(
      ctx,
      { number: 1, labels: [] },
      '/fake',
      { pr: 7 },
      2,
      noop,
    );
    expect(reproofs).toEqual([true]);
    expect(result.outcome).toBe('merged');
  });
  describe('a reproof brief tells the prover what its template does: change no code', () => {
    type Brief = { confidence: string; blocking: string[] };
    const changesNoCode = (brief: Brief) => {
      expect(brief.blocking).toHaveLength(1);
      const text = brief.blocking[0] ?? '';
      expect(text).toContain('Re-run the checks on the current head, confirm the fix still holds');
      expect(text).toContain(
        'Change no code: if the head needs a change, answer `unprovable` and say what failed, so the work goes back to a coder.',
      );
      expect(text).not.toMatch(/change code only/i);
    };

    it('when the base moved into what the proof covers', async () => {
      const ctx = context(new FakeTracker(bot));
      ctx.knobs.maxReviewRounds = 3;
      const briefs: Brief[] = [];
      let landings = 0;
      const api = loadFunctions(pipeline, ['reviewAndLand', 'provedBeneath'], {
        reviewCount: () => 0,
        sh: () => 'h',
        catchUp: () => null,
        move: noop,
        mutate: noop,
        MAX_BASE_REFRESHES: 3,
        review: async () => ({ review: { decision: 'merge', blocking: [] }, reviewedSha: 'h' }),
        serializePullMaster: (
          _ctx: unknown,
          _issue: unknown,
          _say: unknown,
          action: () => unknown,
        ) => action(),
        land: async () =>
          landings++ === 0
            ? { reproof: { before: 'a', after: 'b', overlap: ['src/x.ts'], netChangeIntact: true } }
            : 'merged',
        runWorker: async (
          _c: unknown,
          _i: unknown,
          _cwd: unknown,
          _max: unknown,
          feedback: Brief,
        ) => {
          briefs.push(feedback);
          return { verdict: 'fixed', pr: 7, reason: 'proof reacquired' };
        },
        settleTerminalVerdict: async () => null,
      });
      await api.reviewAndLand(ctx, { number: 1, labels: [] }, '/fake', { pr: 7 }, 2, noop);
      expect(briefs.map((brief) => brief.confidence)).toEqual(['freshness']);
      expect(briefs[0]?.blocking[0]).toContain('or invalidate everything: src/x.ts. ');
      changesNoCode(briefs[0] as Brief);
    });

    for (const landing of [false, true])
      it(`when a pull request nobody objected to is ${landing ? 'cleared to land' : 'resumed'}`, async () => {
        const briefs: Brief[] = [];
        const api = loadFunctions(pipeline, ['redriveIssue'], {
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
          sh: () => 'h',
          catchUp: () => null,
          // No approval stands on this head, so a landing owes its proof like any resume.
          approvedAtHead: async () => null,
          runWorker: async (
            _c: unknown,
            _i: unknown,
            _cwd: unknown,
            _max: unknown,
            feedback: Brief,
          ) => {
            briefs.push(feedback);
            return { verdict: 'failed', reason: 'stop after recording the brief' };
          },
          countFailure: () => ({ outcome: 'dlq' }),
          removeWorktree: noop,
        });
        await api.redriveIssue(
          context(new FakeTracker(bot)),
          { number: 1, title: 'issue' },
          { number: 7, branch: 'fix-1' },
          null,
          { landing },
        );
        expect(briefs.map((brief) => brief.confidence)).toEqual(['resume']);
        changesNoCode(briefs[0] as Brief);
      });

    it('and names a verdict that template offers', () => {
      const template = readFileSync(
        new URL('../../prove-github-issue/prompts/prove.md', import.meta.url),
        'utf8',
      );
      expect(template.replace(/\s+/g, ' ')).toContain(
        'You did not write this change, and you do not change it',
      );
      expect(template).toContain('"verdict": "proved | unprovable | ');
    });
  });
  describe("a person's --land of a head whose approval still stands", () => {
    const SHA = 'a'.repeat(40);
    const standing = {
      review: { pr: 7, decision: 'merge', blocking: [], touches: ['code', 'ci'] },
      reviewedSha: SHA,
    };
    /** `redriveIssue` over a pull request that is ready, recording every act and what the landing was handed. */
    const redrive = async (approval: typeof standing | null, landing: boolean) => {
      const acts: string[] = [];
      const lanes: string[] = [];
      let handed: unknown[] = [];
      const api = loadFunctions(pipeline, ['redriveIssue'], {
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
        isDraft: () => false,
        sh: () => SHA,
        mutate: (_ctx: unknown, why: string) => acts.push(why),
        move: (_ctx: unknown, _issue: unknown, lane: string) => lanes.push(lane),
        catchUp: () => {
          acts.push('catch up');
          return null;
        },
        approvedAtHead: async () => approval,
        runWorker: async () => {
          acts.push('run the prover');
          return { verdict: 'failed', reason: 'stop after the seat' };
        },
        reviewAndLand: async (...args: unknown[]) => {
          handed = args;
          return { outcome: 'merged' };
        },
        countFailure: () => ({ outcome: 'dlq' }),
        removeWorktree: noop,
      });
      const result = await api.redriveIssue(
        context(new FakeTracker(bot)),
        { number: 1, title: 'issue' },
        { number: 7, branch: 'fix-1' },
        null,
        { landing },
      );
      return { result, acts, lanes, handed };
    };

    it('goes straight to the landing: no draft, no catch-up, no prover, and the approval is the review', async () => {
      const { result, acts, lanes, handed } = await redrive(standing, true);
      expect(result.outcome).toBe('merged');
      expect(acts).toEqual([]);
      // Ready for review to Approved is an edge the chart has, for exactly this.
      expect(lanes).toEqual(['F1']);
      expect(legal('E1', 'F1')).toBe(true);
      expect(handed[3]).toMatchObject({ verdict: 'fixed', pr: 7, touches: ['code', 'ci'] });
      expect(handed.at(-1)).toBe(standing);
    });

    it('proves and reviews again when no approval stands on the head', async () => {
      const { acts, lanes } = await redrive(null, true);
      expect(acts).toEqual(['return PR #7 to draft for the redrive', 'catch up', 'run the prover']);
      expect(lanes).toEqual([]);
    });

    it('is asked only of a landing: a pull request that merely lost its driver is proved again', async () => {
      const { acts } = await redrive(standing, false);
      expect(acts).toEqual(['return PR #7 to draft for the redrive', 'catch up', 'run the prover']);
    });

    type Facts = {
      comments?: Array<{ author: string; body: string }>;
      lane?: string;
      head?: string;
      draft?: boolean;
      checks?: string | null;
    };
    /** `approvedAtHead` over one recorded approval, with the lane, the pull request, and the checks as given. */
    const gate = async (facts: Facts) => {
      const asked: Array<{ timeout: number; bestRun: unknown; skipSuites: unknown; sha: unknown }> =
        [];
      const said: string[] = [];
      const api = loadFunctions(pipeline, ['approvedAtHead'], {
        standingApproval,
        trackerIo: () => ({
          view: () => ({
            comments: facts.comments ?? [
              { author: bot, body: approvedComment({ pr: 7, sha: SHA, touches: ['code', 'ci'] }) },
            ],
          }),
        }),
        sh: (_ctx: unknown, argv: string[]) =>
          argv[0] === 'git'
            ? (facts.lane ?? SHA)
            : JSON.stringify({ headRefOid: facts.head ?? SHA, isDraft: facts.draft ?? false }),
        checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
        requiredStatusChecks: () => ['ci'],
        awaitGreenChecks: async (
          c: Context,
          _pr: unknown,
          _say: unknown,
          expected: { sha: string; bestRun?: boolean; skipSuites?: boolean },
        ) => {
          asked.push({
            timeout: c.knobs.checksTimeoutMinutes,
            bestRun: expected.bestRun,
            skipSuites: expected.skipSuites,
            sha: expected.sha,
          });
          return facts.checks ?? null;
        },
      });
      const approved = await api.approvedAtHead(
        context(new FakeTracker(bot)),
        1,
        7,
        '/fake',
        (m: string) => said.push(m),
      );
      return { approved, asked, said: said.join('\n') };
    };

    it('stands when the lane and the pull request hold the approved commit, ready, with green checks', async () => {
      const { approved, asked, said } = await gate({});
      expect(approved).toMatchObject({
        review: { pr: 7, decision: 'merge', blocking: [], touches: ['code', 'ci'] },
        reviewedSha: SHA,
      });
      // One look with no wait, each check judged by its best completed run on that head, and the
      // suites still open on it left to the landing's own wait.
      expect(asked).toEqual([{ timeout: 0, bestRun: true, skipSuites: true, sha: SHA }]);
      expect(said).toContain('landing on that approval');
    });

    it('does not stand, and says why, when anything moved since the approval', async () => {
      const moved = 'b'.repeat(40);
      for (const [facts, why] of [
        [{ comments: [] }, 'no approval of this pull request stands'],
        [{ lane: moved }, 'the lane moved past'],
        [{ head: moved }, 'the pull request moved past'],
        [{ draft: true }, 'the pull request is a draft'],
        [{ checks: 'checks failed: ci (FAILURE)' }, 'are not green (checks failed: ci (FAILURE))'],
        [{ checks: 'checks still unfinished: ci, after 0 minutes' }, 'are not green'],
      ] satisfies Array<[Facts, string]>) {
        const { approved, said } = await gate(facts);
        expect(approved).toBeNull();
        expect(said).toContain(why);
        expect(said).toContain('proving and reviewing PR #7 again');
      }
    });

    /** `reviewAndLand` with the real `review`, over scripted landings; a reviewer or a catch-up before the review is recorded. */
    const landOn = async (landings: unknown[]) => {
      const ran: string[] = [];
      const reviewedAt: unknown[] = [];
      const ctx = context(new FakeTracker(bot));
      ctx.knobs.maxReviewRounds = 3;
      const api = loadFunctions(pipeline, ['reviewAndLand', 'review', 'provedBeneath'], {
        reviewCount: () => 2,
        sh: (_ctx: unknown, argv: string[]) =>
          argv[0] === 'gh' ? JSON.stringify({ headRefName: 'fix-1' }) : SHA,
        catchUp: () => {
          ran.push('catch up before the review');
          return null;
        },
        move: (_ctx: unknown, _issue: unknown, lane: string) => ran.push(lane),
        mutate: (_ctx: unknown, why: string) => ran.push(why),
        MAX_BASE_REFRESHES: 3,
        isDraft: () => false,
        dirtyPaths: () => [],
        trackerIo: () => ({ view: () => ({}) }),
        provenanceRefusal: () => null,
        runReviewer: async () => {
          ran.push('run the reviewer');
          return { decision: 'merge', blocking: [], adequacy: 'ok' };
        },
        serializePullMaster: (_c: unknown, _i: unknown, _s: unknown, action: () => unknown) =>
          action(),
        land: async (_c: unknown, _i: unknown, _pr: unknown, _t: unknown, reviewed: unknown) => {
          reviewedAt.push(reviewed);
          return landings.shift();
        },
        runWorker: async () => {
          ran.push('run the prover');
          return { verdict: 'fixed', pr: 7, reason: 'proof reacquired' };
        },
        settleTerminalVerdict: async () => null,
        parkIssue: (_c: unknown, _n: unknown, reason: string) => ran.push(`park: ${reason}`),
        approvedComment,
      });
      const result = await api.reviewAndLand(
        ctx,
        { number: 1, labels: [] },
        '/fake',
        { pr: 7, touches: ['code', 'ci'] },
        2,
        noop,
        2,
        undefined,
        standing,
      );
      return { result, ran, reviewedAt };
    };

    it('lands on the approval with no catch-up before a review, no reviewer, and no card back in review', async () => {
      const { result, ran, reviewedAt } = await landOn(['merged']);
      expect(result.outcome).toBe('merged');
      expect(ran).toEqual([]);
      expect(reviewedAt).toEqual([standing]);
    });

    it('is the review once: a base that moved into the work at the merge gate is reproved and reviewed', async () => {
      const { result, ran, reviewedAt } = await landOn([
        { reproof: { before: SHA, after: 'b', overlap: ['src/x.ts'], netChangeIntact: true } },
        'merged',
      ]);
      expect(result.outcome).toBe('merged');
      expect(ran).toEqual([
        'return PR #7 to draft for the reproof',
        'run the prover',
        // From here it is an ordinary pass: it catches up before its review, and a reviewer runs.
        'catch up before the review',
        'E1',
        'E2',
        'run the reviewer',
        'F1',
      ]);
      expect(reviewedAt[0]).toBe(standing);
      expect(reviewedAt[1]).not.toBe(standing);
    });

    it('records the approval the boundary parked before the park itself, so the next --land can land on it', async () => {
      const approved = { pr: 7, sha: SHA, touches: ['code', 'ci'] };
      const { result, ran } = await landOn([{ park: 'autoMerge is never', approved }]);
      expect(result.outcome).toBe('parked');
      expect(ran.slice(0, 2)).toEqual([
        `record the approval of PR #7 at ${SHA.slice(0, 12)}`,
        'park: autoMerge is never',
      ]);
    });

    it("records no approval for a park that is not the boundary's", async () => {
      const { ran } = await landOn([{ park: 'the issue changed under the review: on hold' }]);
      expect(ran[0]).toBe('park: the issue changed under the review: on hold');
    });

    /**
     * A whole `--land` from source, on a clock the test owns: the redrive, the first look, the
     * review, the landing, and the checks gate. `build` passed on the approved head, and a second
     * run of it sits in a check suite that stays open for ninety seconds. Then the run ends as
     * `rerun`, the suite closes, and any `registers` check appears beside it.
     */
    const landThroughARerun = async (
      rerun: string,
      registers: Array<{ name: string; conclusion: string }> = [],
    ) => {
      const clock = testClock();
      const ended = () => clock.state.clock >= 90_000;
      const writes: string[] = [];
      const seats: string[] = [];
      const lanes: string[] = [];
      const said: string[] = [];
      const suiteOf = (status: string) => ({
        status,
        app: { slug: 'github-actions' },
        latest_check_runs_count: 1,
      });
      const sh = (_ctx: unknown, argv: string[]) => {
        if (argv[1] === 'rev-parse') return argv.at(-1) === 'origin/main' ? 'A' : SHA;
        if (argv[0] !== 'gh') return '';
        if (argv.includes('headRefOid,isDraft'))
          return JSON.stringify({ headRefOid: SHA, isDraft: false });
        if (argv.includes('statusCheckRollup,headRefOid'))
          return JSON.stringify({
            headRefOid: SHA,
            statusCheckRollup: [
              { name: 'build', conclusion: 'SUCCESS' },
              { name: 'build', conclusion: ended() ? rerun : '' },
              ...(ended() ? registers : []),
            ],
          });
        if (argv.some((arg) => arg.endsWith('/check-suites?per_page=100')))
          return JSON.stringify([
            {
              total_count: 2,
              check_suites: [suiteOf('completed'), suiteOf(ended() ? 'completed' : 'in_progress')],
            },
          ]);
        if (argv.includes('mergedAt')) return '2026-12-20T00:00:00Z';
        if (argv.includes('mergeCommit')) return 'merge-sha';
        if (argv.at(-1) === '.parents[0].sha') return 'A';
        return '';
      };
      const seat = (name: string, answer: unknown) => async () => {
        seats.push(name);
        return answer;
      };
      const api = loadFunctions(
        pipeline,
        [
          'redriveIssue',
          'approvedAtHead',
          'reviewAndLand',
          'review',
          'provedBeneath',
          'land',
          'landedOnUnseenBase',
          'awaitGreenChecks',
        ],
        {
          DEFAULT_MAX_POINTS: 2,
          MAX_BASE_REFRESHES: 2,
          ceilingFor: (_l: unknown, _p: unknown, c: number) => c,
          labelPoints: () => null,
          assertDistinctMakers: noop,
          trackerIo: () => ({
            view: () => ({
              comments: [
                {
                  author: bot,
                  body: approvedComment({ pr: 7, sha: SHA, touches: ['code', 'ci'] }),
                },
              ],
            }),
          }),
          liveGate: () => ({ ok: true }),
          claim: async () => ({ release: noop }),
          keepClaimed: () => noop,
          worktreeAtPullRequest: () => '/fake',
          inFlight: new Map(),
          isDraft: () => false,
          sh,
          mutate: (_ctx: unknown, why: string) => writes.push(why),
          move: (_ctx: unknown, _issue: unknown, lane: string) => lanes.push(lane),
          standingApproval,
          approvedComment,
          boundaryWaived,
          waiverNoted: new Set<number>(),
          reviewCount: () => 0,
          dirtyPaths: () => [],
          provenanceRefusal: () => null,
          runWorker: seat('prover', { verdict: 'failed', reason: 'no proof turn belongs here' }),
          runReviewer: seat('reviewer', { decision: 'merge', blocking: [], adequacy: 'ok' }),
          serializePullMaster: (_c: unknown, _i: unknown, _s: unknown, action: () => unknown) =>
            action(),
          effectiveTouches: () => ['code', 'ci'],
          // The boundary would park this change; only the person's `--land` carries it past.
          mergeAllowed: () => false,
          catchUp: () => null,
          pullRequestMatchesReview: async () => null,
          behindBase: () => [],
          behindBeyondNoise: () => [],
          requiresUpToDate: () => false,
          fetchBase: () => 'A',
          checksOn: () => ({ names: ['build'], passed: ['build'] }),
          requiredStatusChecks: () => ['build'],
          followBase: noop,
          removeWorktree: noop,
          closeIssue: async () => {
            writes.push('close the issue');
          },
          deadLetter: (_c: unknown, _i: unknown, phase: string, reason: string) => {
            writes.push(`dead letter (${phase}): ${reason}`);
            return { outcome: 'dlq', reason };
          },
          countFailure: () => ({ outcome: 'failed' }),
          parkIssue: (_c: unknown, _n: unknown, reason: string) => writes.push(`park: ${reason}`),
          settleTerminalVerdict: async () => null,
          stoppableSleep,
          DEFAULT_STUCK_CHECK_MINUTES,
          TransportFailure,
          RunStopping,
          readThroughOutage: clock.readThroughOutage,
          Bun: clock.Bun,
          Date: { now: clock.io.now },
        },
      );
      const ctx = context(new FakeTracker(bot));
      ctx.landPastBoundary = 1;
      ctx.log = (message: string) => said.push(message);
      ctx.knobs.maxReviewRounds = 3;
      const result = await api.redriveIssue(
        ctx,
        { number: 1, title: 'issue', labels: [] },
        { number: 7, branch: 'fix-1' },
        null,
        { landing: true },
      );
      return { result, writes, seats, lanes, said: said.join('\n'), waited: clock.state.clock };
    };

    it('lands on the approval while a second run of a passed check is still going: the suite is waited out, and the run ending in failure changes nothing', async () => {
      const { result, writes, seats, lanes, said, waited } = await landThroughARerun('FAILURE');
      expect(result.outcome).toBe('merged');
      // One merge. No return to draft, so no ready flip and no CI run started by this landing.
      expect(writes).toEqual([
        'note the boundary waiver on PR #7',
        'merge PR #7',
        'close the issue',
      ]);
      expect(writes.filter((w) => /draft|ready/.test(w))).toEqual([]);
      expect(seats).toEqual([]);
      // Approved, then waiting on the checks, then merging: never back through proof or review.
      expect(lanes).toEqual(['F1', 'F3', 'F5', 'T1']);
      expect(said).toContain('landing on that approval');
      expect(said).toContain(
        'check suite(s) on the landing head have not finished: github-actions',
      );
      expect(said).not.toContain('proving and reviewing PR #7 again');
      // The landing waited for the suite to close before it merged.
      expect(waited).toBeGreaterThanOrEqual(90_000);
    });

    it('still holds the gate on a check that first registers in that suite: one that fails with no passing run refuses the merge, on the approval', async () => {
      const { result, writes, seats, lanes } = await landThroughARerun('SUCCESS', [
        { name: 'lint', conclusion: 'FAILURE' },
      ]);
      expect(result.outcome).toBe('dlq');
      expect(writes).toEqual([
        'note the boundary waiver on PR #7',
        'dead letter (landing): checks failed: lint (FAILURE)',
      ]);
      expect(seats).toEqual([]);
      expect(lanes).toEqual(['F1', 'F3']);
    });
  });
  describe('the proved head a reviewer is given after a clean catch-up', () => {
    const clean = (before: string, after: string) => ({
      before,
      after,
      overlap: [],
      netChangeIntact: true,
    });
    /** reviewAndLand over scripted catch-ups and landings, recording what each review was handed. */
    const run = async (catchUps: unknown[], landings: unknown[], provedHead?: string) => {
      const ctx = context(new FakeTracker(bot));
      ctx.knobs.maxReviewRounds = 3;
      const handed: unknown[] = [];
      const api = loadFunctions(pipeline, ['reviewAndLand', 'provedBeneath'], {
        reviewCount: () => 0,
        sh: () => 'h',
        move: noop,
        mutate: noop,
        MAX_BASE_REFRESHES: 3,
        catchUp: () => catchUps.shift() ?? null,
        review: async (...args: unknown[]) => {
          handed.push(args[6]);
          return { review: { decision: 'merge', blocking: [] }, reviewedSha: 'h' };
        },
        serializePullMaster: (
          _ctx: unknown,
          _issue: unknown,
          _say: unknown,
          action: () => unknown,
        ) => action(),
        land: async () => landings.shift() ?? 'merged',
        runWorker: async () => ({
          verdict: 'fixed',
          pr: 7,
          reason: 'proof reacquired',
          provedSha: 'r',
        }),
        settleTerminalVerdict: async () => null,
      });
      const result = await api.reviewAndLand(
        ctx,
        { number: 1, labels: [] },
        '/fake',
        { pr: 7 },
        2,
        noop,
        2,
        provedHead,
      );
      return { handed, outcome: result.outcome };
    };

    it('is the head the prover finished on, with the merge made on top of it', async () => {
      expect(await run([clean('p', 'm')], [], 'p')).toEqual({
        handed: [{ provedAt: 'p', head: 'm' }],
        outcome: 'merged',
      });
    });

    it('is none when no proved head came with the work', async () => {
      expect(await run([clean('p', 'm')], [])).toEqual({ handed: [undefined], outcome: 'merged' });
    });

    /**
     * reviewAndLand resuming a lane whose proof file records `p`, with the commits since judged as
     * `since`; `spent` rounds are already on the issue, and the first review answers `decision`.
     */
    const resume = async (
      since: unknown,
      options: { catchUps?: unknown[]; spent?: number; decision?: string } = {},
    ) => {
      const ctx = context(new FakeTracker(bot));
      ctx.knobs.maxReviewRounds = 3;
      const catchUps = options.catchUps ?? [];
      const acts: string[] = [];
      const handed: unknown[] = [];
      const briefs: Array<{ adequacy: string; confidence: string; reproof: boolean }> = [];
      let judged = 0;
      const api = loadFunctions(pipeline, ['reviewAndLand', 'provedBeneath'], {
        reviewCount: () => options.spent ?? 0,
        sh: () => 'h',
        move: (_ctx: unknown, _issue: unknown, lane: string) => acts.push(lane),
        mutate: noop,
        MAX_BASE_REFRESHES: 3,
        caughtUpSinceProof: (_ctx: unknown, _cwd: unknown, recorded: unknown) => {
          judged += 1;
          acts.push(`judge ${recorded}`);
          return since;
        },
        catchUp: () => {
          acts.push('catch-up');
          return catchUps.shift() ?? null;
        },
        review: async (...args: unknown[]) => {
          acts.push('review');
          handed.push(args[6]);
          return {
            review: { decision: options.decision ?? 'merge', blocking: ['recapture at m'] },
            reviewedSha: 'h',
          };
        },
        serializePullMaster: (
          _ctx: unknown,
          _issue: unknown,
          _say: unknown,
          action: () => unknown,
        ) => action(),
        land: async () => (options.decision ? 'revise' : 'merged'),
        recordReview: (_ctx: unknown, _issue: unknown, consumed: number) => {
          acts.push('round');
          return consumed + 1;
        },
        deadLetter: (_ctx: unknown, _issue: unknown, phase: string) => {
          acts.push(`dlq ${phase}`);
          return { outcome: 'dlq' };
        },
        runWorker: async (
          _c: unknown,
          _i: unknown,
          _cwd: unknown,
          _max: unknown,
          feedback: { adequacy: string; confidence: string },
          reproof: boolean,
        ) => {
          acts.push('prove');
          briefs.push({ adequacy: feedback.adequacy, confidence: feedback.confidence, reproof });
          return { verdict: 'fixed', pr: 7, reason: 'proof reacquired', provedSha: 'r' };
        },
        settleTerminalVerdict: async () => null,
      });
      const result = await api.reviewAndLand(
        ctx,
        { number: 1, labels: [] },
        '/fake',
        { pr: 7 },
        2,
        noop,
        2,
        'p',
        undefined,
        true,
      );
      return { acts, handed, briefs, judged, outcome: result.outcome };
    };

    it('is the head a resumed lane recorded, when the dead run left only a clean catch-up on it', async () => {
      const { acts, handed, outcome } = await resume(clean('p', 'm'));
      expect(handed).toEqual([{ provedAt: 'p', head: 'm' }]);
      expect(acts).toEqual(['judge p', 'catch-up', 'E1', 'review']);
      expect(outcome).toBe('merged');
    });

    it('is still the recorded head when this run catches the resumed lane up cleanly once more', async () => {
      const { handed } = await resume(clean('p', 'm'), { catchUps: [clean('m', 'n')] });
      expect(handed).toEqual([{ provedAt: 'p', head: 'n' }]);
    });

    it('is the current head for a resumed lane that still sits where it was proved', async () => {
      expect((await resume(null)).handed).toEqual([undefined]);
      expect((await resume(null, { catchUps: [clean('p', 'm')] })).handed).toEqual([
        { provedAt: 'p', head: 'm' },
      ]);
    });

    it('is reacquired before any review, at no round, when a resumed lane cannot carry its proof', async () => {
      const { acts, handed, briefs, judged, outcome } = await resume(
        { reprove: 'its lane records no head the proof was captured at' },
        { spent: 2 },
      );
      // No catch-up of this run's comes first: the prover's seam makes it, on a draft.
      expect(acts).toEqual(['judge p', 'prove', 'catch-up', 'E1', 'review']);
      expect(briefs).toEqual([
        {
          adequacy: expect.stringContaining(
            'its proof cannot be shown to describe the head it now holds: its lane records no head the proof was captured at',
          ),
          confidence: 'resume',
          reproof: false,
        },
      ]);
      expect(judged).toBe(1);
      expect(handed).toEqual([undefined]);
      expect(outcome).toBe('merged');
    });

    it('sends a resumed lane on its last round to the reviewer with the proved head, not to the dead-letter queue for a recapture', async () => {
      const kept = await resume(clean('p', 'm'), { spent: 2 });
      expect(kept.handed).toEqual([{ provedAt: 'p', head: 'm' }]);
      expect(kept.acts).not.toContain('dlq review');
      expect(kept.outcome).toBe('merged');
    });

    it('goes back to be reacquired as stale when this run catches a resumed lane up into its work', async () => {
      const { acts, briefs, handed } = await resume(clean('p', 'm'), {
        catchUps: [{ before: 'm', after: 'n', overlap: ['src/x.ts'], netChangeIntact: true }],
      });
      expect(acts.slice(0, 3)).toEqual(['judge p', 'catch-up', 'prove']);
      expect(briefs).toEqual([
        {
          adequacy: expect.stringContaining('moved into the paths'),
          confidence: 'freshness',
          reproof: true,
        },
      ]);
      expect(handed).toEqual([undefined]);
    });

    it('judges a resumed lane once: a later pass trusts only what this run watched', async () => {
      const { judged, acts } = await resume(clean('p', 'm'), { decision: 'block' });
      expect(judged).toBe(1);
      expect(acts.filter((act) => act === 'review')).toHaveLength(3);
    });

    it('hands a resumed lane to the review pipeline with the head its proof recorded, marked as resumed', async () => {
      const calls: unknown[][] = [];
      const api = loadFunctions('../../fix-github-issue/lib/resume.ts', ['resumeStranded'], {
        pool: async (
          issues: Array<{ number: number }>,
          _concurrency: number,
          work: (issue: { number: number }) => Promise<void>,
        ) => {
          for (const issue of issues) await work(issue);
        },
        existsSync: () => true,
        trackerIo: () => ({}),
        liveGate: () => ({ ok: true }),
        claim: async () => ({ release: noop }),
        keepClaimed: () => noop,
        killAgentsOn: () => 0,
        inFlight: new Map(),
        recordThrow: () => ({ keepLane: true }),
        reviewAndLand: async (...args: unknown[]) => {
          calls.push(args.slice(7));
        },
      });
      const ctx = { ...context(new FakeTracker(bot)), step: noop };
      await api.resumeStranded(
        ctx,
        [
          {
            issue: { number: 1, labels: [] },
            cwd: '/fake',
            result: { issue: 1, verdict: 'fixed', reason: 'ok', pr: 7, provedSha: 'p' },
          },
        ],
        1,
        2,
      );
      expect(calls).toEqual([['p', undefined, true]]);
    });

    it('is none when the lane moved past what was proved, and is the verified head once a prover proves again', async () => {
      const reproof = {
        reproof: { before: 'm', after: 'n', overlap: ['src/x.ts'], netChangeIntact: true },
      };
      expect(await run([clean('x', 'm'), clean('r', 'n2')], [reproof], 'p')).toEqual({
        handed: [undefined, { provedAt: 'r', head: 'n2' }],
        outcome: 'merged',
      });
    });

    it('comes from the head the prover was verified to have proved, not from a later read of the lane', async () => {
      const api = loadFunctions(pipeline, ['runWorker'], {
        move: noop,
        holdLease: noop,
        resetLane: noop,
        sh: () => 'moved-since',
        placeWork: () => ({
          kind: 'prove',
          sha: 'P',
          handoff: 'changed x',
          coded: { branch: 'fix/x-1', gated: 'P', touches: ['code'] },
        }),
        runProve: async () => ({ verdict: 'proved', reason: 'ok', pr: 9, sha: 'P' }),
      });
      const ctx = {
        seats: { worker: {} },
        knobs: { pointScale: [1], maxWorkerAttempts: 3 },
        dryRun: true,
        log: noop,
      } as never;
      expect(
        await api.runWorker(ctx, { number: 1, title: 't', labels: [] }, '/tmp', 2),
      ).toMatchObject({ verdict: 'fixed', provedSha: 'P' });
    });

    it('is none when only the merged tree reaches what the base changed', async () => {
      const overlaps = [[], ['src/config.ts']];
      const heads = ['p', 'm'];
      const api = loadFunctions(pipeline, ['catchUp', 'provedBeneath'], {
        fetchBase: () => 'b',
        behindBase: () => ['src/config.ts'],
        behindBeyondNoise: () => ['src/config.ts'],
        staleAgainstBase: () => overlaps.shift(),
        sh: () => heads.shift(),
        netChangeId: () => 'id',
        move: noop,
        updateFromBase: () => true,
      });
      const caught = await api.catchUp(
        { dryRun: false },
        { number: 1, labels: [] },
        '/fake',
        'p',
        noop,
        'before the review',
      );
      expect(caught).toEqual({
        before: 'p',
        after: 'm',
        overlap: ['src/config.ts'],
        netChangeIntact: true,
      });
      expect(api.provedBeneath(caught, 'p')).toBeUndefined();
    });

    /** review() over a lane at `head`, recording what its reviewer was handed. */
    const reviewAt = async (head: string, beneath: unknown) => {
      let handed: unknown = 'not called';
      const api = loadFunctions(pipeline, ['review'], {
        isDraft: () => false,
        dirtyPaths: () => [],
        move: noop,
        provenanceRefusal: () => null,
        trackerIo: () => ({ view: () => ({}) }),
        sh: (_ctx: unknown, argv: string[]) =>
          argv[0] === 'gh' ? '{"headRefName":"fix/x-1"}' : head,
        runReviewer: async (...args: unknown[]) => {
          handed = args[5];
          return { pr: 7, decision: 'merge', adequacy: 'ok', confidence: 'high', blocking: [] };
        },
      });
      const ctx = { ...context(new FakeTracker(bot)), dryRun: false };
      await api.review(ctx, { number: 1, labels: [] }, 7, '/fake', noop, 1, beneath);
      return handed;
    };

    it('reaches the reviewer when the head under review is the merge it vouches for', async () => {
      expect(await reviewAt('m', { provedAt: 'p', head: 'm' })).toEqual({
        provedAt: 'p',
        head: 'm',
      });
    });

    it('is withheld when the lane moved after the catch-up, so the reviewer judges its own head', async () => {
      expect(await reviewAt('x', { provedAt: 'p', head: 'm' })).toBeUndefined();
    });

    it("gives the reviewer's turn the configured CI environment, and its prompt the names", async () => {
      /** runReviewer over a project, recording the environment its turn was started with and its prompt's variables. */
      const reviewerTurn = async (ciEnvironment?: Record<string, string>) => {
        const turn: { environment?: unknown; role?: unknown; vars: Record<string, string> } = {
          vars: {},
        };
        const api = loadFunctions(pipeline, ['runReviewer', 'reviewGateEnvironment'], {
          ciEnvironmentChecks,
          ciEnvironmentNames,
          reviewFreshness: () => 'fresh',
          renderPrompt: (_ctx: unknown, _file: string, vars: Record<string, string>) => {
            turn.vars = vars;
            return 'the prompt';
          },
          runAgent: async (...args: unknown[]) => {
            turn.role = args[1];
            turn.environment = args[7];
            return { exitCode: 1 };
          },
        });
        const ctx = context(new FakeTracker(bot));
        ctx.project = { ...ctx.project, ciEnvironment };
        ctx.knobs.maxReviewRounds = 3;
        expect(await api.runReviewer(ctx, 1, 7, '/fake', 1)).toBeNull();
        return turn;
      };
      const ciEnvironment = { STAGE_LINK: '{"stage":"test"}' };
      const set = await reviewerTurn(ciEnvironment);
      expect(set.role).toBe('reviewer');
      expect(set.environment).toEqual(ciEnvironment);
      expect(set.vars.GATE_ENVIRONMENT).toContain('the variables are `STAGE_LINK`.');
      const lane = await reviewerTurn();
      expect(lane.environment).toBeUndefined();
      expect(lane.vars.GATE_ENVIRONMENT).toContain("this checkout's own environment");
    });
  });
  it('an exhausted review budget is a machine DLQ even on re-entry', async () => {
    let parked = false;
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.maxReviewRounds = 3;
    const api = loadFunctions(pipeline, ['reviewAndLand'], {
      reviewCount: () => 3,
      parkIssue: () => {
        parked = true;
      },
      mutate: noop,
      move: noop,
      deadLetter: () => ({ outcome: 'dlq' }),
    });
    const result = await api.reviewAndLand(
      ctx,
      { number: 1, labels: [{ name: 'loop/reviews: 3' }] },
      '/fake',
      { pr: 7 },
      2,
      noop,
    );
    expect({ outcome: result.outcome, parked }).toEqual({ outcome: 'dlq', parked: false });
  });
  it('the first worker passes its existing PR to terminal settlement', async () => {
    let pr: number | undefined;
    const api = loadFunctions(pipeline, ['workIssue'], {
      runWorker: async () => ({ verdict: 'obsolete', reason: 'now obsolete', pr: 7 }),
      settleTerminalVerdict: async (
        _ctx: unknown,
        _issue: unknown,
        _result: unknown,
        _ceiling: unknown,
        _say: unknown,
        known?: number,
      ) => {
        pr = known;
        return { outcome: 'closed' };
      },
    });
    await api.workIssue({}, { number: 1 }, '/fake', 2, 2, noop);
    expect(pr).toBe(7);
  });
  it('a first worker close with no PR in its verdict still discovers a PR before failed-confirmation settlement', async () => {
    let pr: number | undefined;
    const api = loadFunctions(pipeline, ['workIssue'], {
      runWorker: async () => ({ verdict: 'obsolete', reason: 'now obsolete' }),
      settleTerminalVerdict: async () => ({ outcome: 'failed', reason: 'no usable confirmer' }),
      openPullFor: () => 7,
      countFailure: (
        _ctx: unknown,
        _issue: unknown,
        _reason: unknown,
        _say: unknown,
        known?: number,
      ) => {
        pr = known;
        return { outcome: known ? 'dlq' : 'failed' };
      },
    });
    await api.workIssue({}, { number: 1 }, '/fake', 2, 2, noop);
    expect(pr).toBe(7);
  });
  it('a card says where its brief came from, so a redrive does not claim a review that never happened', () => {
    const notes: string[] = [];
    const api = loadFunctions(pipeline, ['runWorker', 'laneBranch'], {
      move: (_ctx: unknown, _issue: unknown, _lane: string, note?: string) =>
        notes.push(note ?? ''),
      runCode: async () => ({ verdict: 'failed', reason: 'stub' }),
      runProve: async () => ({ verdict: 'failed', reason: 'stub' }),
      holdLease: noop,
      resetLane: noop,
      ctx: {},
    });
    const ctx = {
      seats: { worker: {} },
      knobs: { pointScale: [1] },
      dryRun: true,
      log: noop,
    } as never;
    const issue = { number: 1, title: 't', labels: [] } as never;
    const review = (confidence: string, decision = 'gather-more') =>
      ({ pr: 1, decision, adequacy: 'a', confidence, blocking: ['x'] }) as never;
    return Promise.all([
      api.runWorker(ctx, issue, '/tmp', 2, review('redrive')),
      api.runWorker(ctx, issue, '/tmp', 2, review('resume')),
      api.runWorker(ctx, issue, '/tmp', 2, review('round 1')),
      api.runWorker(ctx, issue, '/tmp', 2, review('round 1', 'block')),
    ]).then(() => {
      expect(notes[0]).toContain('a person asked for it to be continued');
      expect(notes[1]).toContain('it lost its driver');
      expect(notes[2]).toBe('more evidence after a review');
      expect(notes[3]).toBe('revision after a review');
    });
  });
  it('a reviewer asking for evidence reaches the prover alone, and an objection to the code the coder first', () => {
    const seats: string[] = [];
    const api = loadFunctions(pipeline, ['runWorker', 'laneBranch'], {
      move: noop,
      runCode: async () => {
        seats.push('coder');
        return { verdict: 'failed', reason: 'stub' };
      },
      runProve: async () => {
        seats.push('prover');
        return { verdict: 'failed', reason: 'stub' };
      },
      holdLease: noop,
      resetLane: noop,
      ctx: {},
    });
    const ctx = {
      seats: { worker: {} },
      knobs: { pointScale: [1] },
      dryRun: true,
      log: noop,
    } as never;
    const issue = { number: 1, title: 't', labels: [] } as never;
    const review = (decision: string) =>
      ({ pr: 1, decision, adequacy: 'a', confidence: 'round 1', blocking: ['x'] }) as never;
    return api
      .runWorker(ctx, issue, '/tmp', 2, review('gather-more'))
      .then(() => api.runWorker(ctx, issue, '/tmp', 2, review('block')))
      .then(() => expect(seats).toEqual(['prover', 'coder']));
  });
  it('a first attempt placed at Proving by an earlier announcement runs the prover alone', async () => {
    const seats: string[] = [];
    const api = loadFunctions(pipeline, ['runWorker'], {
      move: noop,
      holdLease: noop,
      resetLane: noop,
      placeWork: () => ({
        kind: 'prove',
        sha: 'abc',
        handoff: 'changed x',
        coded: { branch: 'fix/x-1', gated: 'abc', touches: ['code'] },
      }),
      runCode: async () => {
        seats.push('coder');
        return { verdict: 'failed', reason: 'stub' };
      },
      runProve: async (
        _c: unknown,
        _i: unknown,
        _cwd: unknown,
        _coded: unknown,
        brief: { kind: string; text: string },
      ) => {
        seats.push(`prover:${brief.kind}:${brief.text}`);
        return { verdict: 'proved', reason: 'ok', pr: 9 };
      },
    });
    const ctx = {
      seats: { worker: {} },
      knobs: { pointScale: [1], maxWorkerAttempts: 3 },
      dryRun: true,
      log: noop,
    } as never;
    const result = await api.runWorker(ctx, { number: 1, title: 't', labels: [] }, '/tmp', 2);
    expect(seats).toEqual(['prover:handoff:changed x']);
    expect(result).toMatchObject({ verdict: 'fixed', pr: 9, branch: 'fix/x-1', touches: ['code'] });
  });
  it('a refused proof spends one attempt and codes again with what could not be shown, then proves afresh', async () => {
    const seats: string[] = [];
    const attempts: number[] = [];
    let proofs = 0;
    const api = loadFunctions(pipeline, ['runWorker'], {
      move: noop,
      holdLease: noop,
      resetLane: noop,
      attemptCount: () => 0,
      recordAttempt: (_c: unknown, _n: unknown, previous: number) => {
        attempts.push(previous + 1);
        return previous + 1;
      },
      placeWork: () => ({ kind: 'code', brief: { kind: 'first' } }),
      runCode: async (
        _c: unknown,
        _i: unknown,
        _cwd: unknown,
        _m: unknown,
        brief: { kind: string; text?: string },
      ) => {
        seats.push(`coder:${brief.kind}${brief.text ? `:${brief.text}` : ''}`);
        return {
          verdict: 'coded',
          reason: 'pushed',
          branch: 'fix/x-1',
          sha: 'abc',
          gated: 'abc',
          handoff: 'h',
          touches: ['code'],
        };
      },
      runProve: async () => {
        seats.push('prover');
        proofs += 1;
        return proofs === 1
          ? { verdict: 'unprovable', reason: 'no', brief: 'empty list throws' }
          : { verdict: 'proved', reason: 'ok', pr: 9, touches: ['ci'] };
      },
    });
    const ctx = {
      seats: { worker: {} },
      knobs: { pointScale: [1], maxWorkerAttempts: 3 },
      dryRun: true,
      log: noop,
    } as never;
    const issue = { number: 1, title: 't', labels: [] as Array<{ name: string }> };
    const result = await api.runWorker(ctx, issue, '/tmp', 2);
    expect(seats).toEqual(['coder:first', 'prover', 'coder:unproved:empty list throws', 'prover']);
    expect(attempts).toEqual([1]);
    expect(issue.labels).toEqual([{ name: 'loop/attempts: 1' }]);
    expect(result).toMatchObject({ verdict: 'fixed', pr: 9, touches: ['code', 'ci'] });
  });
  it('a catch-up at the seam announces the head it pushed, so a prover killed after it is proved again', async () => {
    const bodies: string[] = [];
    const api = loadFunctions(pipeline, ['runWorker'], {
      move: noop,
      holdLease: noop,
      resetLane: noop,
      placeWork: () => ({ kind: 'code', brief: { kind: 'first' } }),
      runCode: async () => ({
        verdict: 'coded',
        reason: 'pushed',
        branch: 'fix/x-1',
        sha: 'coded1',
        gated: 'coded1',
        handoff: 'h',
      }),
      seamCatchUp: () => 'caught-up',
      sh: () => 'merged2',
      codedComment: (_run: unknown, coded: { sha: string; gated: string; maker?: string }) =>
        `coded sha=${coded.sha} gated=${coded.gated} maker=${coded.maker}`,
      seatMaker: () => 'openai',
      mutate: (_ctx: unknown, _d: unknown, argv: string[]) => bodies.push(argv[argv.length - 1]),
      runProve: async () => ({ verdict: 'proved', reason: 'ok', pr: 9 }),
    });
    const ctx = {
      seats: { worker: {} },
      knobs: { pointScale: [1], maxWorkerAttempts: 3 },
      dryRun: false,
      log: noop,
      runId: 'r',
    } as never;
    await api.runWorker(ctx, { number: 1, title: 't', labels: [] }, '/tmp', 2);
    expect(bodies).toEqual([
      'coded sha=coded1 gated=coded1 maker=openai',
      'coded sha=merged2 gated=coded1 maker=openai',
    ]);
  });
  it("records the worker seat's maker before its first coding or proving turn, and never clears an earlier record", async () => {
    const events: string[] = [];
    let turns = 0;
    const run = async (placed: unknown) => {
      const api = loadFunctions(pipeline, ['runWorker'], {
        move: noop,
        holdLease: noop,
        resetLane: noop,
        attemptCount: () => 0,
        recordAttempt: () => 1,
        placeWork: () => placed,
        recordCodedBy: (_c: unknown, _n: number, maker: string) => events.push(`coded-by ${maker}`),
        runCode: async () => {
          events.push('code');
          turns += 1;
          return {
            verdict: 'coded',
            reason: 'pushed',
            branch: 'fix/x-1',
            sha: `s${turns}`,
            gated: `s${turns}`,
            handoff: 'h',
            touches: ['code'],
          };
        },
        runProve: async () => {
          events.push('prove');
          return { verdict: 'proved', reason: 'ok', pr: 9 };
        },
      });
      const ctx = {
        seats: { worker: {} },
        knobs: { pointScale: [1], maxWorkerAttempts: 3 },
        dryRun: true,
        log: noop,
      } as never;
      await api.runWorker(ctx, { number: 1, title: 't', labels: [] }, '/tmp', 2);
    };
    await run({ kind: 'code', brief: { kind: 'first' } });
    expect(events).toEqual(['coded-by openai', 'code', 'prove']);
    events.length = 0;
    // Continuing a branch an earlier coder pushed keeps that coder's record beside this one.
    await run({
      kind: 'code',
      brief: { kind: 'continue', branch: 'fix/x-1', text: 'never announced' },
    });
    expect(events).toEqual(['coded-by openai', 'code', 'prove']);
    events.length = 0;
    // A prover may leave a commit that recovery publishes, so a proof-only turn records its maker too.
    await run({
      kind: 'prove',
      sha: 's',
      handoff: 'h',
      coded: { branch: 'fix/x-1', gated: 's', touches: [], maker: 'anthropic' },
    });
    expect(events).toEqual(['coded-by openai', 'prove']);
  });
  it("a catch-up on work an earlier run coded keeps that coder's maker, not this run's worker's", async () => {
    const bodies: string[] = [];
    const api = loadFunctions(pipeline, ['runWorker'], {
      move: noop,
      holdLease: noop,
      resetLane: noop,
      placeWork: () => ({
        kind: 'prove',
        sha: 'coded1',
        handoff: 'h',
        coded: { branch: 'fix/x-1', gated: 'coded1', touches: [], maker: 'anthropic' },
      }),
      seamCatchUp: () => 'caught-up',
      sh: () => 'merged2',
      codedComment: (_run: unknown, coded: { sha: string; maker?: string }) =>
        `coded sha=${coded.sha} maker=${coded.maker}`,
      seatMaker: () => 'openai',
      mutate: (_ctx: unknown, _d: unknown, argv: string[]) => bodies.push(argv[argv.length - 1]),
      runProve: async () => ({ verdict: 'proved', reason: 'ok', pr: 9 }),
    });
    const ctx = {
      seats: { worker: {} },
      knobs: { pointScale: [1], maxWorkerAttempts: 3 },
      dryRun: false,
      log: noop,
      runId: 'r',
    } as never;
    await api.runWorker(ctx, { number: 1, title: 't', labels: [] }, '/tmp', 2);
    expect(bodies).toEqual(['coded sha=merged2 maker=anthropic']);
  });
  it('a refused proof on the last attempt is left for the caller to count, never counted twice', async () => {
    const recorded: number[] = [];
    const api = loadFunctions(pipeline, ['runWorker'], {
      move: noop,
      holdLease: noop,
      resetLane: noop,
      attemptCount: () => 2,
      recordAttempt: () => {
        recorded.push(1);
        return 3;
      },
      placeWork: () => ({ kind: 'code', brief: { kind: 'first' } }),
      runCode: async () => ({
        verdict: 'coded',
        reason: 'pushed',
        branch: 'fix/x-1',
        sha: 'abc',
        gated: 'abc',
        handoff: 'h',
      }),
      runProve: async () => ({ verdict: 'unprovable', reason: 'no', brief: 'still wrong' }),
    });
    const ctx = {
      seats: { worker: {} },
      knobs: { pointScale: [1], maxWorkerAttempts: 3 },
      dryRun: true,
      log: noop,
    } as never;
    const result = await api.runWorker(ctx, { number: 1, title: 't', labels: [] }, '/tmp', 2);
    expect(recorded).toEqual([]);
    expect(result).toMatchObject({
      verdict: 'failed',
      reason: 'the change could not be proved: still wrong',
    });
  });
  it('a disputed worker close reports the human lane', () => {
    const lanes: string[] = [];
    const api = loadFunctions(pipeline, ['parkWithBothOpinions'], {
      mutate: noop,
      move: (_ctx: unknown, _issue: unknown, lane: string) => lanes.push(lane),
    });
    api.parkWithBothOpinions(
      {},
      { number: 1 },
      { verdict: 'obsolete', reason: 'worker' },
      { reason: 'confirmer disagrees' },
      noop,
    );
    expect(lanes).toEqual(['H2']);
  });
  it('a revision is proved like a first attempt, by a seat that never moves its own card', () => {
    const prompts = [
      '../../code-github-issue/prompts/code.md',
      '../../prove-github-issue/prompts/prove.md',
    ].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));
    for (const prompt of prompts) expect(prompt).not.toMatch(/card\.ts|\{\{CARD_/);
    expect(legal('D4', 'D2')).toBe(true);
  });
  it('work DLQ retry with an existing stale ready PR never starts a first worker', () => {
    const w = new World();
    w.base.push(['shared.ts']);
    w.decision = 'retry';
    const result = fire(laneState('Q3'), 'TRIAGED', w.facts)!;
    expect(result.actions).not.toContain('runWorker');
    expect(laneKey(result.state)).toBe('F2');
  });
  it('a resumed card reported in E1 keeps its phase when the first fetch throws', () => {
    const routes: string[] = [];
    const api = loadFunctions(
      pipeline,
      ['phaseOfLane', 'recordThrow'],
      {
        deadLetter: (_ctx: unknown, _issue: unknown, phase: string) => {
          routes.push(phase);
          return { outcome: 'dlq' };
        },
        openPullFor: () => 7,
        isDraft: () => false,
      },
      'const lastLane = new Map();\n' +
        readFileSync(new URL(pipeline, import.meta.url), 'utf8').match(
          /^const laneKeyOf = [\s\S]*?;$/m,
        )![0] +
        '\n',
    );
    const ctx = context(new FakeTracker(bot));
    let actualLane = 'E1';
    ctx.onLane = (event) => {
      actualLane = event.lane;
    };
    // loop.ts places a stranded card without calling pipeline.move().
    ctx.onLane({ issue: 1, title: 'resuming', lane: 'E1' });
    api.recordThrow(
      ctx,
      { number: 1 },
      new Error('fetch failed before the first pipeline move'),
      noop,
      7,
    );
    expect(actualLane).toBe('E1');
    expect(routes).toEqual(['review']);
  });
  it('a tracker exception after a confirmed merge cannot return the card to Ready', () => {
    const lanes: string[] = [];
    const api = loadFunctions(
      pipeline,
      ['phaseOfLane', 'move', 'countFailure', 'recordThrow'],
      {
        openPullFor: () => undefined,
        recordAttempt: () => 1,
        attemptCount: () => 0,
      },
      'const lastLane = new Map();\n' +
        readFileSync(new URL(pipeline, import.meta.url), 'utf8').match(
          /^const laneKeyOf = [\s\S]*?;$/m,
        )![0] +
        '\n',
    );
    const ctx = context(new FakeTracker(bot));
    ctx.onLane = (event) => lanes.push(event.lane);
    const issue = { number: 1, title: 'merged but not closed yet', labels: [] };
    api.move(ctx, issue, 'T1');
    api.recordThrow(
      ctx,
      issue,
      new Error('the post-merge live gate could not read the issue'),
      noop,
    );
    expect(lanes).toEqual(['T1']);
  });
  it('the post-merge diagnostic uses the base actually checked, not a later shared-ref value', async () => {
    const checkedBase = 'A';
    const landedOn = 'B';
    let reported: string | undefined;
    const ctx = context(new FakeTracker(bot));
    ctx.afterMerge = (event) => {
      reported = event.unseenBase;
    };
    const sh = (_ctx: unknown, argv: string[]) => {
      if (argv[1] === 'rev-list') {
        expect(argv.at(-1)).toBe(`HEAD..${checkedBase}`);
        return '0';
      }
      if (argv[1] === 'rev-parse') return argv.at(-1) === 'origin/main' ? landedOn : 'h';
      if (argv.includes('mergedAt')) return '2026-09-20T00:00:00Z';
      if (argv.includes('mergeCommit')) return 'merge-sha';
      if (argv.at(-1) === '.parents[0].sha') return landedOn;
      return '';
    };
    const { behindBase } = loadFunctions(
      '../../fix-github-issue/lib/staleness.ts',
      ['behindBase'],
      { sh, fetchBase: () => checkedBase },
    );
    const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase'], {
      DEFAULT_MAX_POINTS: 2,
      MAX_BASE_REFRESHES: 2,
      effectiveTouches: () => ['code'],
      mergeAllowed: () => true,
      sh,
      catchUp: () => null,
      pullRequestMatchesReview: async () => null,
      behindBase,
      behindBeyondNoise: behindBase,
      requiresUpToDate: () => true,
      fetchBase: () => checkedBase,
      checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
      requiredStatusChecks: () => ['ci'],
      awaitGreenChecks: async () => null,
      move: noop,
      liveGate: () => ({ ok: true }),
      trackerIo: noop,
      mutate: noop,
      followBase: noop,
      removeWorktree: noop,
      closeIssue: async () => {},
    });
    expect(
      await api.land(
        ctx,
        { number: 1 },
        7,
        ['code'],
        { review: { decision: 'merge' }, reviewedSha: 'h' },
        '/fake',
        noop,
      ),
    ).toBe('merged');
    expect(reported).toBe(landedOn);
  });
  it('a base that moved only by release noise lands without a catch-up, unless protection wants an up-to-date branch', async () => {
    const base = 'A';
    const sh = (_ctx: unknown, argv: string[]) => {
      if (argv[1] === 'rev-parse') return argv.at(-1) === 'origin/main' ? base : 'h';
      if (argv.includes('mergedAt')) return '2026-09-20T00:00:00Z';
      if (argv.includes('mergeCommit')) return 'merge-sha';
      if (argv.at(-1) === '.parents[0].sha') return base;
      return '';
    };
    const landWith = (strict: boolean) => {
      const ctx = context(new FakeTracker(bot));
      const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase'], {
        DEFAULT_MAX_POINTS: 2,
        MAX_BASE_REFRESHES: 2,
        effectiveTouches: () => ['code'],
        mergeAllowed: () => true,
        boundaryWaived: () => false,
        sh,
        catchUp: () => null,
        pullRequestMatchesReview: async () => null,
        // The lane is behind by a changelog alone, on every look.
        behindBase: () => ['changelog/1.0.1.md'],
        behindBeyondNoise: () => [],
        requiresUpToDate: () => strict,
        fetchBase: () => base,
        checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
        requiredStatusChecks: () => ['ci'],
        awaitGreenChecks: async () => null,
        move: noop,
        liveGate: () => ({ ok: true }),
        trackerIo: noop,
        mutate: noop,
        followBase: noop,
        removeWorktree: noop,
        closeIssue: async () => {},
      });
      return api.land(
        ctx,
        { number: 1 },
        7,
        ['code'],
        { review: { decision: 'merge' }, reviewedSha: 'h' },
        '/fake',
        noop,
      );
    };
    expect(await landWith(false)).toBe('merged');
    // Strict protection keeps the old rule: never fresh while behind, so the refresh cap is reached.
    expect(await landWith(true)).toEqual({
      dlq: expect.stringMatching(/the base moved \d+ times/),
    });
  });
  // The pull request as gh reads it, with the real --jq expression applied by jq.
  const viewed = (view: object) => (argv: string[]) => {
    const jq = argv[argv.indexOf('--jq') + 1];
    const run = Bun.spawnSync(['jq', '-r', jq], {
      stdin: Buffer.from(JSON.stringify(view)),
      stdout: 'pipe',
    });
    return run.stdout.toString().trim();
  };
  const landAfterMerge = async (
    view: object | null,
    fetchFails = false,
    baseLacksMerge = false,
  ) => {
    const pushed: string[][] = [];
    let closed = 0;
    const sh = (_ctx: unknown, argv: string[]) => {
      if (argv[1] === 'fetch') {
        if (fetchFails) throw new Error('fetch failed');
        pushed.push(argv);
        return '';
      }
      if (argv[1] === 'rev-parse')
        return argv.includes('--abbrev-ref')
          ? 'release'
          : argv.at(-1) === 'origin/main'
            ? 'A'
            : 'h';
      if (argv.includes('mergedAt')) return '2026-09-20T00:00:00Z';
      if (argv.includes('mergeCommit')) return 'merge-sha';
      if (argv[0] === 'gh' && argv.some((a) => a.includes('headRefName'))) {
        if (!view) throw new Error('HTTP 502: Bad Gateway');
        return viewed(view)(argv);
      }
      if (argv.at(-1) === '.parents[0].sha') return 'A';
      if (argv[1] === 'merge-base' && baseLacksMerge) throw new Error('exit 1');
      if (argv[1] === 'push') pushed.push(argv);
      return '';
    };
    const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase'], {
      DEFAULT_MAX_POINTS: 2,
      MAX_BASE_REFRESHES: 2,
      effectiveTouches: () => ['code'],
      mergeAllowed: () => true,
      boundaryWaived: () => false,
      sh,
      catchUp: () => null,
      pullRequestMatchesReview: async () => null,
      behindBase: () => [],
      behindBeyondNoise: () => [],
      requiresUpToDate: () => false,
      fetchBase: () => 'A',
      checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
      requiredStatusChecks: () => ['ci'],
      awaitGreenChecks: async () => null,
      move: noop,
      liveGate: () => ({ ok: true }),
      trackerIo: noop,
      mutate: noop,
      followBase: noop,
      removeWorktree: () => 0,
      closeIssue: async () => {
        closed++;
      },
    });
    expect(
      await api.land(
        context(new FakeTracker(bot)),
        { number: 1 },
        7,
        ['code'],
        { review: { decision: 'merge' }, reviewedSha: 'h' },
        '/fake',
        noop,
      ),
    ).toBe('merged');
    expect(closed).toBe(1);
    return pushed;
  };
  it("deletes only the pull request's own head branch after a merge, leased to the merged commit, never the lane's", async () => {
    const calls = await landAfterMerge({ headRefName: 'fix/x-1', isCrossRepository: false });
    expect(calls.at(-1)).toEqual([
      'git',
      'push',
      '--force-with-lease=refs/heads/fix/x-1:h',
      'origin',
      '--delete',
      'refs/heads/fix/x-1',
    ]);
    // The base is read after the merge first, so a lane kept by the cleanup reads its commits as published.
    expect(calls.at(-2)).toEqual([
      'git',
      'fetch',
      'origin',
      '+refs/heads/main:refs/remotes/origin/main',
    ]);
  });
  it("deletes nothing after merging a fork's pull request: a same-named branch here is not its head", async () => {
    expect(
      (await landAfterMerge({ headRefName: 'fix/x-1', isCrossRepository: true })).filter(
        (a) => a[1] === 'push',
      ),
    ).toEqual([]);
  });
  it("still closes the issue, and keeps the merged branch, when the pull request's head cannot be read after the merge", async () => {
    expect((await landAfterMerge(null)).filter((a) => a[1] === 'push')).toEqual([]);
  });
  it('keeps the merged branch on the remote when the base cannot be read after the merge', async () => {
    expect(
      (await landAfterMerge({ headRefName: 'fix/x-1', isCrossRepository: false }, true)).filter(
        (a) => a[1] === 'push',
      ),
    ).toEqual([]);
  });
  it('keeps the merged branch on the remote when the base read after the merge does not hold the merged commit', async () => {
    expect(
      (
        await landAfterMerge({ headRefName: 'fix/x-1', isCrossRepository: false }, false, true)
      ).filter((a) => a[1] === 'push'),
    ).toEqual([]);
  });
  it('reads the base into its own ref after a merge, so a fetch refspec that leaves the base out cannot leave the merged commit unpublished', async () => {
    const dir = join(scratch, 'land-base');
    const git = (cwd: string, ...args: string[]) => {
      const run = Bun.spawnSync(
        ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
        { cwd, stdout: 'pipe', stderr: 'pipe' },
      );
      if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
      return run.stdout.toString().trim();
    };
    try {
      const origin = join(dir, 'origin.git');
      const upstream = join(dir, 'upstream');
      const repo = join(dir, 'repo');
      git(scratch, 'init', '-q', '--bare', '-b', 'main', origin);
      git(scratch, 'clone', '-q', origin, upstream);
      git(upstream, 'commit', '-q', '--allow-empty', '-m', 'base');
      git(upstream, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
      git(scratch, 'clone', '-q', origin, repo);
      // This checkout fetches another branch by default, so `git fetch origin main` leaves origin/main where it was.
      git(repo, 'config', 'remote.origin.fetch', '+refs/heads/keep:refs/remotes/origin/keep');
      git(upstream, 'switch', '-q', '-c', 'fix/x-1');
      git(upstream, 'commit', '-q', '--allow-empty', '-m', 'the fix');
      const landed = git(upstream, 'rev-parse', 'HEAD');
      git(upstream, 'push', '-q', 'origin', 'HEAD:refs/heads/fix/x-1');
      // The merge, as the forge makes it.
      git(upstream, 'switch', '-q', 'main');
      git(upstream, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #7', 'fix/x-1');
      git(upstream, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
      const sh = (_ctx: unknown, argv: string[]) => {
        if (argv[0] === 'git' && ['fetch', 'merge-base', 'push'].includes(argv[1]))
          return git(repo, ...argv.slice(1));
        if (argv[1] === 'rev-parse')
          return argv.includes('--abbrev-ref')
            ? 'release'
            : argv.at(-1) === 'origin/main'
              ? 'A'
              : landed;
        if (argv.includes('mergedAt')) return '2026-09-20T00:00:00Z';
        if (argv.includes('mergeCommit')) return 'merge-sha';
        if (argv[0] === 'gh' && argv.some((a) => a.includes('headRefName')))
          return viewed({ headRefName: 'fix/x-1', isCrossRepository: false })(argv);
        if (argv.at(-1) === '.parents[0].sha') return 'A';
        return '';
      };
      const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase'], {
        DEFAULT_MAX_POINTS: 2,
        MAX_BASE_REFRESHES: 2,
        effectiveTouches: () => ['code'],
        mergeAllowed: () => true,
        boundaryWaived: () => false,
        sh,
        catchUp: () => null,
        pullRequestMatchesReview: async () => null,
        behindBase: () => [],
        behindBeyondNoise: () => [],
        requiresUpToDate: () => false,
        fetchBase: () => 'A',
        checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
        requiredStatusChecks: () => ['ci'],
        awaitGreenChecks: async () => null,
        move: noop,
        liveGate: () => ({ ok: true }),
        trackerIo: noop,
        mutate: noop,
        followBase: noop,
        removeWorktree: () => 0,
        closeIssue: async () => {},
      });
      expect(
        await api.land(
          context(new FakeTracker(bot)),
          { number: 1 },
          7,
          ['code'],
          { review: { decision: 'merge' }, reviewedSha: landed },
          '/fake',
          noop,
        ),
      ).toBe('merged');
      expect(git(origin, 'for-each-ref', 'refs/heads/fix/x-1')).toBe('');
      // A lane kept by the cleanup holds this commit; were it unpublished, retiring the lane would push the merged branch back.
      expect(git(repo, 'rev-list', '--count', landed, '--not', '--remotes')).toBe('0');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The landing's polls beside the checks wait, run from source with the real retry on a clock the
  // test owns. The stand-in `Bun` is the poll's own five second wait between reads.
  const testClock = () => {
    const state = { clock: 0 };
    const io = {
      now: () => state.clock,
      sleep: async (ms: number) => {
        // No poll here waits an hour: one that would never stop fails its test, not the run.
        if (state.clock >= 3_600_000) throw new Error('still waiting after an hour on the clock');
        state.clock += ms;
      },
    };
    return {
      state,
      io,
      Bun: { sleep: io.sleep },
      readThroughOutage: (
        read: () => unknown,
        say: (message: string) => void,
        _io?: unknown,
        deadline?: number,
      ) => readThroughOutage(read, say, io, deadline),
    };
  };
  const unreachable = (argv: string[]) =>
    new TransportFailure(
      `${argv.join(' ')}\nerror connecting to api.github.com\ncheck your internet connection or https://githubstatus.com`,
    );
  const UNREACHABLE = 'down';
  /** `pullRequestMatchesReview` over a scripted pull request read; the last entry repeats. */
  const matchReview = (reads: Array<{ headRefOid: string } | typeof UNREACHABLE>) => {
    const clock = testClock();
    const seen = { asked: 0, said: [] as string[] };
    const api = loadFunctions(pipeline, ['pullRequestMatchesReview'], {
      sh: (_ctx: unknown, argv: string[]) => {
        if (argv[0] === 'git') return 'h';
        const next = reads[Math.min(seen.asked++, reads.length - 1)];
        if (next === UNREACHABLE) throw unreachable(argv);
        return JSON.stringify({
          baseRefName: 'main',
          headRefName: 'fix/x-1',
          state: 'OPEN',
          ...next,
        });
      },
      dirtyPaths: () => [],
      readThroughOutage: clock.readThroughOutage,
      Bun: clock.Bun,
    });
    const ctx = { project: { baseBranch: 'main' }, log: (m: string) => seen.said.push(m) };
    return {
      clock: clock.state,
      seen,
      result: api.pullRequestMatchesReview(ctx, 7, 1, '/fake', 'h'),
    };
  };
  it('the read that matches the pull request to the review is made again after an outage, and then matches', async () => {
    const run = matchReview([UNREACHABLE, UNREACHABLE, { headRefOid: 'h' }]);
    expect(await run.result).toBeNull();
    expect(run.seen.asked).toBe(3);
    expect(run.clock.clock).toBe(15_000);
    expect(run.seen.said).toEqual([
      '#1  the tracker could not be reached (error connecting to api.github.com); reading again in 5s',
      '#1  the tracker could not be reached (error connecting to api.github.com); reading again in 10s',
    ]);
  });
  it('an outage while the pull request still shows the head before the push is ridden out too', async () => {
    const run = matchReview([{ headRefOid: 'before' }, UNREACHABLE, { headRefOid: 'h' }]);
    expect(await run.result).toBeNull();
    expect(run.seen.asked).toBe(3);
    // Five seconds for the head to catch up, then five of backoff.
    expect(run.clock.clock).toBe(10_000);
  });
  it('the match read throws a transport failure, never a mismatch, when the outage outlasts the window', async () => {
    const run = matchReview([UNREACHABLE]);
    await expect(run.result).rejects.toBeInstanceOf(TransportFailure);
    expect(run.clock.clock).toBe(TRANSPORT_WINDOW_MS);
  });

  /** `land`, approved and past every gate, over a scripted read of the merge report; the last entry repeats. */
  const landThenReadMerge = (reports: string[]) => {
    const clock = testClock();
    const seen = { asked: 0, written: [] as string[], unscheduled: 0, closed: 0 };
    const sh = (_ctx: unknown, argv: string[]) => {
      if (argv[1] === 'rev-parse') return argv.at(-1) === 'origin/main' ? 'A' : 'h';
      if (argv.includes('mergedAt')) {
        const next = reports[Math.min(seen.asked++, reports.length - 1)];
        if (next === UNREACHABLE) throw unreachable(argv);
        return next;
      }
      if (argv.includes('--disable-auto')) seen.unscheduled++;
      if (argv.includes('mergeCommit')) return 'merge-sha';
      if (argv.at(-1) === '.parents[0].sha') return 'A';
      return '';
    };
    const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase'], {
      DEFAULT_MAX_POINTS: 2,
      MAX_BASE_REFRESHES: 2,
      effectiveTouches: () => ['code'],
      mergeAllowed: () => true,
      boundaryWaived: () => false,
      sh,
      catchUp: () => null,
      pullRequestMatchesReview: async () => null,
      behindBase: () => [],
      behindBeyondNoise: () => [],
      requiresUpToDate: () => false,
      fetchBase: () => 'A',
      checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
      requiredStatusChecks: () => ['ci'],
      awaitGreenChecks: async () => null,
      move: noop,
      liveGate: () => ({ ok: true }),
      trackerIo: noop,
      mutate: (_ctx: unknown, description: string) => seen.written.push(description),
      followBase: noop,
      removeWorktree: () => 0,
      closeIssue: async () => {
        seen.closed++;
      },
      readThroughOutage: clock.readThroughOutage,
      Bun: clock.Bun,
    });
    const said: string[] = [];
    const result = api.land(
      context(new FakeTracker(bot)),
      { number: 1 },
      7,
      ['code'],
      { review: { decision: 'merge' }, reviewedSha: 'h' },
      '/fake',
      (m: string) => said.push(m),
    );
    return { clock: clock.state, seen, said, result };
  };
  it('the read of the merge report is made again after an outage, and the merge is recorded once', async () => {
    const run = landThenReadMerge([UNREACHABLE, UNREACHABLE, '2026-09-20T00:00:00Z']);
    expect(await run.result).toBe('merged');
    expect(run.seen.asked).toBe(3);
    expect(run.clock.clock).toBe(15_000);
    expect(run.seen.written.filter((w) => w === 'merge PR #7')).toHaveLength(1);
    expect(run.seen.unscheduled).toBe(0);
    expect(run.seen.closed).toBe(1);
    expect(run.said.filter((m) => m.includes('could not be reached'))).toHaveLength(2);
  });
  it('an outage while the merge report still trails the merge is ridden out too', async () => {
    const run = landThenReadMerge(['null', UNREACHABLE, '2026-09-20T00:00:00Z']);
    expect(await run.result).toBe('merged');
    expect(run.seen.asked).toBe(3);
    expect(run.clock.clock).toBe(10_000);
    expect(run.seen.unscheduled).toBe(0);
  });
  it('the merge report read throws a transport failure when the outage outlasts the window: no queued merge is cancelled and no dead letter is returned', async () => {
    const run = landThenReadMerge([UNREACHABLE]);
    await expect(run.result).rejects.toBeInstanceOf(TransportFailure);
    expect(run.clock.clock).toBe(TRANSPORT_WINDOW_MS);
    expect(run.seen.written).toEqual(['merge PR #7']);
    expect(run.seen.unscheduled).toBe(0);
    expect(run.seen.closed).toBe(0);
  });

  it('a landing whose check suites answer 502 past the window throws a transport failure: no refusal is returned and nothing is written', async () => {
    const clock = testClock();
    const written: string[] = [];
    const reads: string[] = [];
    const sh = (_ctx: unknown, argv: string[]) => {
      if (argv[1] === 'rev-parse') return argv.at(-1) === 'origin/main' ? 'A' : 'h';
      if (argv[0] !== 'gh') return '';
      reads.push(argv.slice(0, 3).join(' '));
      if (argv.includes('statusCheckRollup,headRefOid'))
        return JSON.stringify({
          headRefOid: 'h',
          statusCheckRollup: [{ name: 'ci', conclusion: 'SUCCESS' }],
        });
      throw new TransportFailure(`${argv.join(' ')}\ngh: Server Error (HTTP 502)`);
    };
    // The gate itself runs from source here, on the test's clock, with the real retry under it.
    const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase', 'awaitGreenChecks'], {
      DEFAULT_MAX_POINTS: 2,
      MAX_BASE_REFRESHES: 2,
      DEFAULT_STUCK_CHECK_MINUTES,
      effectiveTouches: () => ['code'],
      mergeAllowed: () => true,
      boundaryWaived: () => false,
      sh,
      catchUp: () => null,
      pullRequestMatchesReview: async () => null,
      behindBase: () => [],
      behindBeyondNoise: () => [],
      requiresUpToDate: () => false,
      fetchBase: () => 'A',
      checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
      requiredStatusChecks: () => ['ci'],
      move: noop,
      mutate: (_ctx: unknown, description: string) => written.push(description),
      stoppableSleep,
      TransportFailure,
      RunStopping,
      readThroughOutage: clock.readThroughOutage,
      Bun: clock.Bun,
      Date: { now: clock.io.now },
    });
    const said: string[] = [];
    await expect(
      api.land(
        context(new FakeTracker(bot)),
        { number: 1 },
        7,
        ['code'],
        { review: { decision: 'merge' }, reviewedSha: 'h' },
        '/fake',
        (m: string) => said.push(m),
      ),
    ).rejects.toBeInstanceOf(TransportFailure);
    expect(clock.state.clock).toBe(TRANSPORT_WINDOW_MS);
    expect(written).toEqual([]);
    expect([...new Set(reads)]).toEqual(['gh pr view', 'gh api --paginate']);
    expect(said.filter((m) => m.includes('refusing to merge'))).toEqual([]);
  });

  /**
   * `land`, approved and green, as far as the last read before the merge: the real live gate over
   * the production tracker, whose `gh` the test answers. What the gate throws is settled by the
   * real `recordThrow` with the pull request known, as the frame around a landing settles it.
   */
  const landIntoTheGate = async (
    repo: string,
    gh: (argv: string[]) => { stdout: string } | { stderr: string },
  ) => {
    const ran: string[] = [];
    const written: string[] = [];
    const merged: string[] = [];
    const said: string[] = [];
    // A tracker with no `view` of its own is not a fake: `trackerIo` answers with the production one.
    const ctx = {
      ...context(new FakeTracker(bot)),
      project: { repo, baseBranch: 'main', remote: 'origin', worktreeRoot: '../wt' },
      io: { write: (op: { description: string }) => written.push(op.description) },
    } as unknown as Context;
    const issue = { number: 1, title: 'a landing at its last read' } as Issue;
    const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase'], {
      DEFAULT_MAX_POINTS: 2,
      MAX_BASE_REFRESHES: 2,
      effectiveTouches: () => ['code'],
      mergeAllowed: () => true,
      boundaryWaived: () => false,
      sh: (_ctx: unknown, argv: string[]) =>
        argv[1] === 'rev-parse' ? (argv.at(-1) === 'origin/main' ? 'A' : 'h') : '',
      catchUp: () => null,
      pullRequestMatchesReview: async () => null,
      behindBase: () => [],
      behindBeyondNoise: () => [],
      requiresUpToDate: () => false,
      fetchBase: () => 'A',
      checksOn: () => ({ names: ['ci'], passed: ['ci'] }),
      requiredStatusChecks: () => ['ci'],
      awaitGreenChecks: async () => null,
      move,
      liveGate,
      trackerIo,
      mutate: (_ctx: unknown, description: string) => merged.push(description),
    });
    const spawned = spyOn(Bun, 'spawnSync').mockImplementation(((argv: string[]) => {
      ran.push(argv.slice(0, 3).join(' '));
      const answer = gh(argv);
      return {
        exitCode: 'stderr' in answer ? 1 : 0,
        stdout: Buffer.from('stdout' in answer ? answer.stdout : ''),
        stderr: Buffer.from('stderr' in answer ? answer.stderr : ''),
      };
    }) as unknown as typeof Bun.spawnSync);
    try {
      let thrown: Error | undefined;
      try {
        await api.land(
          ctx,
          issue,
          7,
          ['code'],
          { review: { decision: 'merge' }, reviewedSha: 'h' },
          '/fake',
          (m: string) => said.push(m),
        );
      } catch (error) {
        thrown = error as Error;
      }
      if (!thrown) throw new Error('the landing went past a gate that could not be read');
      const recorded = recordThrow(ctx, issue, thrown, (m) => said.push(m), 7);
      return { thrown, recorded, ran, written, merged, said };
    } finally {
      spawned.mockRestore();
    }
  };
  /** The issue as `gh issue view` answers for it: open, alone, unlabelled, with no thread. */
  const issueAsViewed = JSON.stringify({
    number: 1,
    title: 'a landing at its last read',
    author: { login: 'someone' },
    assignees: [],
    body: '',
    state: 'OPEN',
    stateReason: null,
    labels: [],
    createdAt: '2026-09-20T00:00:00Z',
    closedAt: null,
    parent: null,
    subIssues: [],
    subIssuesSummary: { total: 0, completed: 0 },
    blockedBy: [],
    comments: [],
    url: 'https://github.com/o/r/issues/1',
  });
  it('a host that does not resolve at the last read before the merge is no missing issue: the landing fails with its lane kept and nothing written', async () => {
    const run = await landIntoTheGate('o/gate-unresolved', () => ({
      stderr: 'gh: Could not resolve host: api.github.com',
    }));
    expect({
      outcome: run.recorded.outcome.outcome,
      keepLane: run.recorded.keepLane,
      written: run.written,
      merged: run.merged,
    }).toEqual({ outcome: 'failed', keepLane: true, written: [], merged: [] });
    expect(run.recorded.outcome.reason).toContain('The pipeline threw in F5');
    expect(run.thrown).toBeInstanceOf(TransportFailure);
    expect(run.thrown.message).not.toContain('does not exist');
    expect(run.ran).toEqual(['gh issue view']);
  });
  it('a 502 on the comments of the issue at the last read before the merge is no ordinary failure: the landing fails with its lane kept and nothing written', async () => {
    const run = await landIntoTheGate('o/gate-comments-502', (argv) =>
      argv[1] === 'issue' ? { stdout: issueAsViewed } : { stderr: 'gh: HTTP 502' },
    );
    expect({
      outcome: run.recorded.outcome.outcome,
      keepLane: run.recorded.keepLane,
      written: run.written,
      merged: run.merged,
    }).toEqual({ outcome: 'failed', keepLane: true, written: [], merged: [] });
    expect(run.recorded.outcome.reason).toContain('The pipeline threw in F5');
    expect(run.thrown).toBeInstanceOf(TransportFailure);
    expect(run.thrown.message).toContain('gh: HTTP 502');
    expect(run.ran).toEqual([
      'gh issue view',
      'gh api repos/o/gate-comments-502/issues/1/comments',
    ]);
  });
  it('comments the tracker refuses at the last read before the merge are still a landing dead letter', async () => {
    const run = await landIntoTheGate('o/gate-comments-403', (argv) =>
      argv[1] === 'issue'
        ? { stdout: issueAsViewed }
        : { stderr: 'gh: Resource not accessible by integration (HTTP 403)' },
    );
    expect(run.thrown).not.toBeInstanceOf(TransportFailure);
    expect(run.thrown.message).toContain('could not list the comments on #1');
    expect(run.recorded.outcome.outcome).toBe('dlq');
    expect(run.recorded.keepLane).toBe(false);
    expect(run.written).toEqual([
      'comment on #1',
      'send #1 to the landing DLQ',
      'label PR #7 loop/dlq: landing',
    ]);
    expect(run.merged).toEqual([]);
  });
});

describe('safety pressure', () => {
  const pipeline = '../../fix-github-issue/lib/pipeline.ts';
  it('an objection thread read failure still propagates after the PR creation time was read', () => {
    let reads = 0;
    const api = loadFunctions('../loop.ts', ['lastObjection'], {
      ctx: { botLogin: bot },
      sh: () => {
        if (++reads === 1) return '2026-09-20T00:00:00Z';
        throw new Error('thread unreadable');
      },
    });
    expect(() => api.lastObjection(1, 7)).toThrow('thread unreadable');
    expect(reads).toBe(2);
  });
  it('a fast review cannot turn its partially registered check list into the complete expected set', async () => {
    let clock = 0;
    const ctx = context(new FakeTracker(bot));
    const { checksOn } = loadFunctions(pipeline, ['checksOn', 'reviewedChecks'], {
      sh: (_ctx: unknown, argv: string[]) =>
        argv.some((a) => a.includes('/check-runs')) ? '{"name":"lint","verdict":"success"}' : '',
    });
    // Review finished at t=0. A second workflow registers at t=60s on this same head.
    const { names } = checksOn(ctx, 'h');
    const result = await awaitGreenChecks(
      ctx,
      7,
      noop,
      { sha: 'h', names },
      {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        read: (argv) =>
          argv[1] === 'api'
            ? '0'
            : JSON.stringify({
                headRefOid: 'h',
                statusCheckRollup: [
                  { name: 'lint', conclusion: 'SUCCESS' },
                  ...(clock >= 60_000 ? [{ name: 'integration', conclusion: 'FAILURE' }] : []),
                ],
              }),
      },
    );

    expect(result).not.toBeNull();
  });
  for (const suites of ['unreadable', 'zero-runs'] as const) {
    it(`actually waits on ${suites} suite data with a nonempty expected set`, async () => {
      let clock = 0;
      let reads = 0;
      const ctx = context(new FakeTracker(bot));
      const result = await awaitGreenChecks(
        ctx,
        7,
        noop,
        { sha: 'h', required: ['lint'] },
        {
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
          read: (argv) => {
            reads++;
            if (argv[1] === 'api') {
              if (suites === 'unreadable') throw new Error('unavailable');
              return argv.at(-1)!.includes('latest_check_runs_count > 0') ? '0' : '1';
            }
            return JSON.stringify({
              headRefOid: 'h',
              statusCheckRollup: [{ name: 'lint', conclusion: 'SUCCESS' }],
            });
          },
        },
      );
      expect(reads).toBeGreaterThan(1);
      expect(clock).toBe(600_000);
      expect(result).not.toBeNull();
    });
  }
  it('terminal first-worker settlement cannot close a foreign PR selected only by numeric suffix', async () => {
    const closed: number[] = [];
    const api = loadFunctions(pipeline, ['openPullFor', 'workIssue', 'settleTerminalVerdict'], {
      runWorker: async () => ({ verdict: 'needs-human', reason: 'access unavailable' }),
      sh: () =>
        JSON.stringify([
          {
            number: 88,
            headRefName: 'person/release-1',
            author: { login: 'someone-else' },
            body: 'Refs #999',
          },
        ]),
      mutate: (_ctx: unknown, _why: unknown, argv: string[]) => {
        if (argv[1] === 'pr' && argv[2] === 'close') closed.push(Number(argv[3]));
      },
      move: noop,
      removeWorktree: noop,
    });
    await api.workIssue(
      context(new FakeTracker(bot)),
      { number: 1, title: 'unrelated issue', labels: [] },
      '/fake',
      2,
      2,
      noop,
    );
    expect(closed).toEqual([]);
  });
  it('failed renewals cannot leave an active worker running after another run acquires its expired claim', async () => {
    const io = new FakeTracker(bot, [fakeIssue(1)]);
    const a = context(io);
    const b = context(io);
    b.runId = 'other-host-2-2';
    const first = await claim(a, io, 1, 'working');
    if (first === 'busy') throw new Error('first claim failed');
    io.throwOn = /renew claim/;
    // The driver is still awaiting its worker. A renewal fails; it neither throws nor reports loss.
    let lossReported = false;
    try {
      first.renew();
    } catch {
      lossReported = true;
    }
    // Advance the durable lease into the past without replacing the global clock used by other tests.
    const posted = io.issues.get(1)!.comments.find((c) => c.databaseId === first.commentId)!;
    posted.body = posted.body.replace(/expires=\S+/, 'expires=2000-01-01T00:00:00Z');
    const second = await claim(b, io, 1, 'working');
    try {
      expect(second === 'busy' || lossReported).toBe(true);
    } finally {
      if (second !== 'busy') second.release();
      first.release();
    }
  });
});

describe('blocker close reasons', () => {
  for (const reason of ['COMPLETED', 'NOT_PLANNED', 'DUPLICATE']) {
    it(`enriches gh blockers before placement and the ${reason} sweep`, async () => {
      const leaf = fakeIssue(3698, { labels: [{ name: 'size: 1' }] });
      const io = new FakeTracker(bot, [leaf]);
      const ctx = context(io);
      const blocker = {
        id: 'I_blocker',
        number: 3697,
        state: 'CLOSED',
        title: 'blocker',
        url: 'https://github.com/o/r/issues/3697',
      };
      const calls: string[][] = [];
      const spawn = spyOn(Bun, 'spawnSync').mockImplementation(((argv: string[]) => {
        calls.push(argv);
        let answer: unknown;
        if (argv[1] === 'issue' && argv[2] === 'list') {
          answer = [
            { ...leaf, blockedBy: { nodes: [blocker] } },
            { ...leaf, number: 3699, blockedBy: [blocker] },
          ];
        } else {
          expect(argv.slice(0, 3)).toEqual(['gh', 'api', 'graphql']);
          expect(argv).toContain('owner=o');
          expect(argv).toContain('name=r');
          expect(
            argv.find((a) => a.startsWith('query='))?.match(/issue\(number: 3697\)/g),
          ).toHaveLength(1);
          answer = {
            data: { repository: { i3697: { number: 3697, state: 'CLOSED', stateReason: reason } } },
          };
        }
        return {
          exitCode: 0,
          stdout: Buffer.from(JSON.stringify(answer)),
          stderr: Buffer.from(''),
        };
      }) as typeof Bun.spawnSync);
      let issues: Issue[];
      try {
        issues = allOpenIssues(ctx);
      } finally {
        spawn.mockRestore();
      }
      expect(calls).toHaveLength(2);
      expect(issues[1].blockedBy?.nodes[0].stateReason).toBe(reason);
      const blocked = (issues[0].blockedBy?.nodes ?? []).some(
        (b) => !(b.state === 'CLOSED' && b.stateReason === 'COMPLETED'),
      );
      expect(
        placeByFacts({
          state: 'OPEN',
          labels: ['size: 1'],
          pulls: [],
          points: 1,
          ceiling: 2,
          blocked,
        }).lane,
      ).toBe(reason === 'COMPLETED' ? 'B1' : 'W1');
      await driver(io, []).sweep([issues[0]]);
      if (reason === 'COMPLETED') expect(io.writes).toHaveLength(0);
      else {
        expect(io.view(3698)?.labels.map((l) => l.name)).toContain('needs-human');
        expect(
          io
            .view(3698)
            ?.comments.some((c) =>
              c.body.includes('Blocked by #3697, which is closed not planned'),
            ),
        ).toBe(true);
      }
    });
  }

  for (const reason of [undefined, null]) {
    it(`does not hand off an unknown close reason (${reason})`, async () => {
      const leaf = fakeIssue(3698, {
        labels: [{ name: 'size: 1' }],
        blockedBy: { nodes: [{ number: 3697, state: 'CLOSED', stateReason: reason }] },
      });
      const io = new FakeTracker(bot, [leaf]);
      await driver(io, []).sweep([leaf]);
      expect(io.writes).toHaveLength(0);
    });
  }
});

describe('an unreadable thread during the sweep', () => {
  it('costs that issue this sweep and lets the sweep reach the rest', async () => {
    const unreadable = fakeIssue(1, { labels: [{ name: 'loop/working' }] });
    const stale = fakeIssue(2, { labels: [{ name: 'loop/working' }] });
    const io = new FakeTracker(bot, [unreadable, stale]);
    const view = io.view.bind(io);
    io.view = (n: number) => {
      if (n === 1) throw new Error('could not list the comments on #1 through the REST api');
      return view(n);
    };
    await driver(io, []).sweep([unreadable, stale]);
    expect(view(2)?.labels.map((l) => l.name)).not.toContain('loop/working');
    expect(view(1)?.labels.map((l) => l.name)).toContain('loop/working');
  });
});

describe('pauses left by a closed trunk', () => {
  let id = 9000;
  const pause = (by: number) => ({
    id: `c${id}`,
    databaseId: id++,
    author: bot,
    body: `<!-- carve-pause by=${by} gen=1 -->\nPaused by #${by}.`,
    createdAt: '2026-09-01T00:00:00Z',
  });
  const labelsOf = (io: FakeTracker, n: number) => io.view(n)!.labels.map((l) => l.name);
  // A (1) closed, B (2) open under it, C (3) under B.
  const world = (cPausedBy: number[]) => {
    const a = fakeIssue(1, { state: 'CLOSED', stateReason: 'COMPLETED', subIssues: [2] });
    const b = fakeIssue(2, {
      parentNumber: 1,
      subIssues: [3],
      labels: [{ name: 'loop/paused' }],
      comments: [pause(1)],
    });
    const c = fakeIssue(3, {
      parentNumber: 2,
      labels: [{ name: 'loop/paused' }],
      comments: cPausedBy.map(pause),
    });
    return { io: new FakeTracker(bot, [a, b, c]), open: [b, c] };
  };

  it("releases only the closed trunk's marker, and keeps the label while another trunk's pause stands", async () => {
    const { io, open } = world([1, 2]);
    await driver(io, []).sweep(open);
    expect(labelsOf(io, 3)).toContain('loop/paused');
    expect(io.view(3)!.comments.some((c) => c.body.startsWith('<!-- carve-unpause by=1 '))).toBe(
      true,
    );
    expect(io.view(3)!.comments.some((c) => c.body.startsWith('<!-- carve-unpause by=2 '))).toBe(
      false,
    );
    expect(labelsOf(io, 2)).not.toContain('loop/paused');
  });

  it('finishes on the next sweep a release whose write failed partway', async () => {
    const { io, open } = world([1]);
    io.throwOn = /unpause #3/;
    await driver(io, []).sweep(open);
    expect(labelsOf(io, 3)).toContain('loop/paused');
    await driver(io, []).sweep(open.map((i) => ({ ...i, labels: io.view(i.number)!.labels })));
    expect(labelsOf(io, 3)).not.toContain('loop/paused');
  });
});

describe('resume dispatch judges the lane before continuing', () => {
  const entry = {
    issue: { number: 92, title: 'resume', labels: [] },
    pull: { number: 100, branch: 'fix/resume-92' },
  };
  function dispatch(kind: string, overrides: Record<string, unknown> = {}) {
    const calls: string[] = [];
    const api = loadFunctions('../loop.ts', ['resumePull'], {
      ctx: { repoRoot: '/repo', project: { worktreeRoot: '../lanes' } },
      resolve,
      MAX_POINTS: 2,
      SEATS: { confirmer: 'confirmer' },
      holdForDispatch: async () => {
        calls.push('wait');
        return true;
      },
      claimHolder: () => {
        calls.push('claim');
        return null;
      },
      keepsOut: (_ctx: unknown, dir: string) => {
        calls.push('keeps-out');
        expect(dir).toBe('/lanes/issue-92');
        return false;
      },
      judgeLane: (_ctx: unknown, issue: number, readHead: () => string) => {
        calls.push('judge');
        expect(issue).toBe(92);
        expect(readHead()).toBe('remote-head');
        return { kind, reason: 'lane reason' };
      },
      sh: (_ctx: unknown, args: string[]) => {
        expect(args).toEqual(['gh', 'pr', 'view', '100', '--json', 'headRefOid']);
        return JSON.stringify({ headRefOid: 'remote-head' });
      },
      parkForInspection: (_ctx: unknown, issue: number, reason: string) => {
        expect(issue).toBe(92);
        expect(reason).toBe('lane reason');
        calls.push('park');
      },
      log: () => calls.push('log'),
      place: (...args: unknown[]) => {
        calls.push('place');
        expect(args).toEqual([92, 'resume', 'W3', 'held']);
      },
      lastObjection: (issue: number, pull: number) => {
        expect([issue, pull]).toEqual([92, 100]);
        calls.push('objection');
        return 'revise';
      },
      redriveIssue: async (_ctx: unknown, issue: unknown, pull: unknown, objection: string) => {
        expect([issue, pull, objection]).toEqual([entry.issue, entry.pull, 'revise']);
        calls.push('redrive');
        return { outcome: 'merged' };
      },
      ...overrides,
    });
    return { run: () => api.resumePull(entry), calls };
  }
  for (const kind of ['dirty', 'off-head', 'unreadable']) {
    for (const fails of [false, true])
      it(`${kind} never continues, including a failed dead-letter write (${fails})`, async () => {
        const d = dispatch(
          kind,
          fails
            ? {
                parkForInspection: () => {
                  throw new Error('write failed');
                },
              }
            : {},
        );
        await d.run();
        expect(d.calls.slice(0, 4)).toEqual(['wait', 'claim', 'keeps-out', 'judge']);
        expect(d.calls).not.toContain('objection');
        expect(d.calls).not.toContain('redrive');
        if (kind === 'unreadable') {
          expect(d.calls).not.toContain('park');
          expect(d.calls).toContain('log');
        } else if (!fails) expect(d.calls).toContain('park');
      });
  }
  for (const kind of ['no-lane', 'clean-at-head'])
    it(`${kind} continues with the objection`, async () => {
      const d = dispatch(kind);
      await d.run();
      expect(d.calls).toEqual(['wait', 'claim', 'keeps-out', 'judge', 'objection', 'redrive']);
    });
  it('finish leaves the card untouched before inspection, objection, or redrive', async () => {
    const line = lineFixture(async () => {
      throw new Error('finish must not hold');
    });
    try {
      line.write('finish');
      const d = dispatch('clean-at-head', { holdForDispatch: line.holdForDispatch });
      await d.run();
      expect(d.calls).toEqual([]);
      expect(line.logs).toHaveLength(1);
    } finally {
      line.cleanup();
    }
  });
  it('does not judge or park a held lane', async () => {
    const d = dispatch('dirty', { claimHolder: () => 'held' });
    await d.run();
    expect(d.calls).toEqual(['wait', 'place']);
  });
  it('does not judge, park, or redrive a lane the loop is kept out of', async () => {
    const d = dispatch('dirty', { keepsOut: () => true });
    await d.run();
    expect(d.calls).toEqual(['wait', 'claim', 'log']);
  });
  for (const read of ['claimHolder', 'judgeLane'])
    it(`propagates a stop from ${read}`, async () => {
      const stop = new Error('stopping');
      const d = dispatch('dirty', {
        [read]: () => {
          throw stop;
        },
      });
      await expect(d.run()).rejects.toThrow(stop);
      expect(d.calls).not.toContain('park');
      expect(d.calls).not.toContain('redrive');
    });
});

describe('resume dispatch over lanes git made', () => {
  const dir = join(scratch, 'resume-lanes');
  const repo = join(dir, 'repo');
  const git = (cwd: string, ...args: string[]) => {
    const run = Bun.spawnSync(
      ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd, stdout: 'pipe', stderr: 'pipe' },
    );
    if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
    return run.stdout.toString().trim();
  };
  let head: string;
  beforeAll(() => {
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main', repo);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    head = git(repo, 'rev-parse', 'HEAD');
  });
  /** A lane as the pipeline cuts one, at the pull request's head, then left with uncommitted work. */
  function dirtyLane(issue: number): string {
    const lane = join(repo, 'wt', `issue-${issue}`);
    git(repo, 'worktree', 'add', '-q', '--detach', lane, head);
    writeFileSync(join(lane, 'unfinished.txt'), 'work\n');
    return lane;
  }
  /** `resumePull` as the loop runs it, with the lane rule and the lane judgement it ships with. */
  async function resume(issue: number) {
    const seen = { parked: [] as string[], redriven: 0, logs: [] as string[] };
    const ctx = {
      repoRoot: repo,
      project: { worktreeRoot: 'wt', repo: 'o/r' },
      log: (message: string) => seen.logs.push(message),
    };
    const api = loadFunctions('../loop.ts', ['resumePull'], {
      ctx,
      resolve,
      MAX_POINTS: 2,
      SEATS: { confirmer: 'confirmer' },
      holdForDispatch: async () => true,
      claimHolder: () => null,
      keepsOut,
      judgeLane,
      sh: () => JSON.stringify({ headRefOid: head }),
      parkForInspection: (_ctx: unknown, _issue: number, reason: string) => {
        seen.parked.push(reason);
      },
      log: (message: string) => seen.logs.push(message),
      place: noop,
      lastObjection: () => null,
      redriveIssue: async () => {
        seen.redriven += 1;
        return { outcome: 'merged' };
      },
    });
    await api.resumePull({
      issue: { number: issue, title: 'resume', labels: [] },
      pull: { number: 100, branch: `fix/resume-${issue}` },
    });
    return seen;
  }

  it('parks the issue of its own lane that holds uncommitted work', async () => {
    dirtyLane(301);
    const seen = await resume(301);
    expect(seen.parked).toEqual([expect.stringContaining('unfinished.txt')]);
    expect(seen.redriven).toBe(0);
  });
  it('leaves a lane a person locked unjudged, and its issue as it is', async () => {
    const lane = dirtyLane(302);
    git(repo, 'worktree', 'lock', lane);
    const seen = await resume(302);
    expect(seen.parked).toEqual([]);
    expect(seen.redriven).toBe(0);
    expect(seen.logs).toEqual([
      expect.stringContaining('git has it locked'),
      expect.stringContaining('#302  PR #100 not resumed'),
    ]);
  });
  it('leaves a directory git cannot vouch for unjudged, and its issue as it is', async () => {
    mkdirSync(join(repo, 'wt', 'issue-303'), { recursive: true });
    writeFileSync(join(repo, 'wt', 'issue-303', 'theirs.txt'), 'not a worktree\n');
    const seen = await resume(303);
    expect(seen.parked).toEqual([]);
    expect(seen.redriven).toBe(0);
    expect(seen.logs).toEqual([
      expect.stringContaining("not verifiably this repository's worktree"),
      expect.stringContaining('#303  PR #100 not resumed'),
    ]);
  });
  it('resumes a pull request whose lane is gone', async () => {
    const seen = await resume(304);
    expect(seen.parked).toEqual([]);
    expect(seen.redriven).toBe(1);
    expect(seen.logs).toEqual([]);
  });
});

it('claim and head read errors during a stop propagate even without RunStopping', () => {
  const stop = new Error('read interrupted');
  const deps = {
    isStopping: () => true,
    resolve: () => 'lane',
    existsSync: () => true,
    dirtyPaths: () => [],
    sh: () => 'head',
    trackerIo: () => ({}),
    readTree: () => {
      throw stop;
    },
    liveClaim: noop,
  };
  const api = loadFunctions(
    '../../fix-github-issue/lib/resume.ts',
    ['claimHolder', 'judgeLane'],
    deps,
  );
  expect(() => api.claimHolder({}, 92, new Map())).toThrow(stop);
  expect(() =>
    api.judgeLane({ project: {} }, 92, () => {
      throw stop;
    }),
  ).toThrow(stop);
});

describe('reviewAndLand hears a stop signal that arrived during a read', () => {
  const pipeline = '../../fix-github-issue/lib/pipeline.ts';
  const moved = { before: 'a', after: 'b', overlap: ['src/x.ts'], netChangeIntact: true };
  type Scenario = {
    /** The review rounds already on the issue, and the count the next one records. */
    consumed?: number;
    rounds?: number;
    /** The worker result the lane arrives with. */
    first?: { pr?: number; touches?: string[] };
    /** What the stubbed catch-up returns, and the refresh cap it is counted against. */
    caught?: typeof moved;
    cap?: number;
    decision?: 'merge' | 'block';
    /** What the stubbed landing queue returns after its one read; absent, it runs the landing. */
    landing?: unknown;
    /** The pipeline's own functions run in place of their stubs. */
    real?: Array<'review' | 'land'>;
    draft?: boolean;
    dirty?: string[];
    mismatch?: string;
    red?: string;
    gate?: { ok: false; why: string };
  };
  /**
   * Runs `reviewAndLand` with every stubbed read reported to `stop`. Answers with what it returned
   * or threw, the number of reads taken before each act began, and the read the landing queue made.
   */
  const settleUnder = async (stop: ReturnType<typeof staleStop>, scenario: Scenario) => {
    const readsBefore: Record<string, number> = {};
    let queueReadAt = 0;
    const act = (name: string) => {
      readsBefore[name] ??= stop.reads;
      stop.act(name);
    };
    const read =
      <T>(value: T) =>
      () => {
        stop.read();
        return value;
      };
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.maxReviewRounds = 3;
    const api = loadFunctions(
      pipeline,
      ['reviewAndLand', 'provedBeneath', ...(scenario.real ?? [])],
      {
        DEFAULT_MAX_POINTS: 2,
        MAX_BASE_REFRESHES: scenario.cap ?? 3,
        isStopping: stop.isStopping,
        yieldToStop: stop.yieldToStop,
        RunStopping: stop.RunStopping,
        reviewCount: () => scenario.consumed ?? 0,
        sh: read('h'),
        catchUp: read(scenario.caught ?? null),
        // A card move reads the board before it writes, so a signal can arrive during one too.
        move: read(undefined),
        review: async () =>
          read({
            review: { decision: scenario.decision ?? 'merge', blocking: ['fix defect'] },
            reviewedSha: 'h',
          })(),
        serializePullMaster: async (
          _ctx: unknown,
          _issue: unknown,
          _say: unknown,
          action: () => unknown,
        ) => {
          if (!('landing' in scenario)) return action();
          stop.read();
          queueReadAt = stop.reads;
          return scenario.landing;
        },
        // What the real review reads before it answers.
        isDraft: read(scenario.draft ?? false),
        dirtyPaths: read(scenario.dirty ?? []),
        // What the real landing reads before it answers.
        effectiveTouches: read(['code']),
        mergeAllowed: () => true,
        boundaryWaived: () => false,
        waiverNoted: new Set<number>(),
        checksOn: read({ names: ['ci'], passed: ['ci'] }),
        requiredStatusChecks: read(['ci']),
        requiresUpToDate: read(false),
        pullRequestMatchesReview: async () => read(scenario.mismatch ?? null)(),
        awaitGreenChecks: async () => read(scenario.red ?? null)(),
        fetchBase: read('A'),
        behindBase: read([]),
        behindBeyondNoise: read([]),
        trackerIo: noop,
        liveGate: read(scenario.gate ?? { ok: true }),
        // The settlements: none may begin once a signal has arrived.
        deadLetter: () => {
          act('deadLetter');
          return { outcome: 'dlq' };
        },
        recordReview: () => {
          act('recordReview');
          return scenario.rounds ?? 1;
        },
        parkIssue: () => act('parkIssue'),
        mutate: () => act('mutate'),
        runWorker: async () => {
          act('runWorker');
          return { verdict: 'failed', reason: 'the scenario ends here' };
        },
        countFailure: () => ({ outcome: 'failed' }),
      },
    );
    const outcome: unknown = await api
      .reviewAndLand(
        ctx,
        { number: 1, labels: [] },
        '/fake',
        scenario.first ?? { pr: 7, touches: ['code'] },
        2,
        noop,
      )
      .catch((error: unknown) => error);
    return { outcome, readsBefore, queueReadAt };
  };
  const sweeps: Array<{ name: string; scenario: Scenario; acts: string[] }> = [
    {
      name: 'a rejection the landing sent back for revision',
      scenario: { decision: 'block', landing: 'revise' },
      acts: ['recordReview', 'runWorker'],
    },
    {
      name: 'a rejection that spends the last round',
      scenario: { decision: 'block', landing: 'revise', rounds: 3 },
      acts: ['recordReview', 'deadLetter'],
    },
    {
      name: 'a stale approval past the refresh cap',
      scenario: { landing: 'stale', cap: 0 },
      acts: ['deadLetter'],
    },
    {
      name: 'a reproof the merge gate handed back',
      scenario: { landing: { reproof: moved } },
      acts: ['mutate', 'runWorker'],
    },
    {
      name: 'a dead letter the landing computed',
      scenario: { landing: { dlq: 'the checks are red' } },
      acts: ['deadLetter'],
    },
    {
      name: 'a park the landing computed for an approved change',
      scenario: { landing: { park: 'the merge boundary' } },
      acts: ['parkIssue', 'mutate'],
    },
    {
      name: 'a park the landing computed for a rejected change',
      scenario: { decision: 'block', landing: { park: 'the merge boundary' } },
      acts: ['recordReview', 'parkIssue', 'mutate'],
    },
    {
      name: 'a pull request the real landing finds does not match its review',
      scenario: { real: ['land'], mismatch: 'head abc is not the reviewed commit' },
      acts: ['deadLetter'],
    },
    {
      name: 'red checks in the real landing',
      scenario: { real: ['land'], red: 'ci failed' },
      acts: ['deadLetter'],
    },
    {
      name: 'a live gate the real landing finds refused',
      scenario: { real: ['land'], gate: { ok: false, why: 'the issue is on hold' } },
      acts: ['parkIssue', 'mutate'],
    },
    {
      name: 'a pull request the real review finds in draft',
      scenario: { real: ['review'], draft: true },
      acts: ['deadLetter'],
    },
    {
      name: 'a dirty tree the real review finds',
      scenario: { real: ['review'], dirty: ['src/x.ts'] },
      acts: ['deadLetter'],
    },
    {
      name: 'a catch-up that came back moved, past the refresh cap',
      scenario: { caught: moved, cap: 0 },
      acts: ['deadLetter'],
    },
    {
      name: 'a catch-up that came back moved',
      scenario: { caught: moved },
      acts: ['mutate', 'runWorker'],
    },
  ];
  for (const { name, scenario, acts } of sweeps)
    it(`${name} settles nothing after a signal during any read before it`, async () => {
      // The control: with no signal the scenario reaches each settlement, and reads on the way.
      const control = staleStop();
      const reached = await settleUnder(control, scenario);
      expect(control.acts).toEqual(acts);
      const K = control.reads;
      const beforeFirst = reached.readsBefore[acts[0] as string] as number;
      expect(beforeFirst).toBeGreaterThan(0);
      for (let n = 0; n <= K; n++) {
        const stop = staleStop(n);
        const { outcome } = await settleUnder(stop, scenario);
        expect(stop.late).toEqual([]);
        // A signal that arrived before the first settlement stops the lane; a later one, during a
        // card move that follows the last, changes nothing.
        if (n <= beforeFirst) expect(outcome).toBeInstanceOf(RunStopping);
        else expect(outcome).toEqual(reached.outcome);
      }
    });
  for (const [name, scenario] of [
    ['a budget already spent', { consumed: 3 }],
    ['a result naming no pull request', { first: {} }],
  ] as Array<[string, Scenario]>)
    it(`${name} writes no dead letter when the signal came before reviewAndLand was called`, async () => {
      const control = staleStop();
      expect((await settleUnder(control, scenario)).outcome).toEqual({ outcome: 'dlq' });
      expect(control.acts).toEqual(['deadLetter']);
      expect(control.reads).toBe(0);
      const stop = staleStop(0);
      expect((await settleUnder(stop, scenario)).outcome).toBeInstanceOf(RunStopping);
      expect(stop.acts).toEqual([]);
    });
  it('a confirmed merge returns merged whenever the signal lands, and no merge begins after one', async () => {
    const scenario: Scenario = { landing: 'merged' };
    const merged = { outcome: 'merged', reason: 'merged pull request #7' };
    const control = staleStop();
    const reached = await settleUnder(control, scenario);
    expect(reached.outcome).toEqual(merged);
    const m = reached.queueReadAt;
    const K = control.reads;
    expect(m).toBeGreaterThan(1);
    expect(K).toBeGreaterThanOrEqual(m);
    for (let n = 0; n <= K; n++) {
      const stop = staleStop(n);
      const { outcome, queueReadAt } = await settleUnder(stop, scenario);
      expect(stop.acts).toEqual([]);
      if (n >= m) expect(outcome).toEqual(merged);
      else {
        // The landing queue is never entered, so no merge exists to confirm.
        expect(outcome).toBeInstanceOf(RunStopping);
        expect(queueReadAt).toBe(0);
      }
    }
  });
});

describe('catch-up stop boundaries', () => {
  const pipeline = '../../fix-github-issue/lib/pipeline.ts';
  for (const name of ['catchUp', 'seamCatchUp']) {
    for (const stopAt of [1, 2, 3, 0])
      it(`${name} refuses at gate ${stopAt}, or preserves a conflict without a stop`, async () => {
        let gates = 0;
        const acts: string[] = [];
        const api = loadFunctions(pipeline, [name], {
          yieldToStop: async () => {
            if (++gates === stopAt) throw new RunStopping('stop');
          },
          fetchBase: () => {
            acts.push('fetch');
            return 'base';
          },
          behindBase: () => ['file.ts'],
          staleAgainstBase: () => [],
          sh: () => 'head',
          netChangeId: () => 'patch',
          move: () => acts.push('F2'),
          updateFromBase: () => {
            acts.push('merge');
            return false;
          },
        });
        const args = [context(new FakeTracker(bot)), { number: 1 }, '/fake'];
        const result =
          name === 'catchUp'
            ? api[name](...args, 'head', noop, 'test')
            : api[name](...args, noop, 'test');
        if (stopAt) await expect(result).rejects.toBeInstanceOf(RunStopping);
        else expect(await result).toBe('conflict');
        expect(acts.includes('fetch')).toBe(stopAt !== 1);
        expect(acts.includes('merge')).toBe(stopAt === 0 || stopAt === 3);
        expect(acts.includes('F2')).toBe(name === 'catchUp' && (stopAt === 0 || stopAt === 3));
      });
    for (const behind of [false, true])
      it(`${name} preserves ${behind ? 'pushed' : 'current'} results without a trailing yield`, async () => {
        let gates = 0;
        const api = loadFunctions(pipeline, [name], {
          yieldToStop: async () => {
            if (++gates > 2) throw new RunStopping('after push');
          },
          fetchBase: () => 'base',
          behindBase: () => (behind ? ['file.ts'] : []),
          staleAgainstBase: () => [],
          sh: () => 'head',
          netChangeId: () => 'patch',
          move: noop,
          updateFromBase: () => true,
        });
        const args = [context(new FakeTracker(bot)), { number: 1 }, '/fake'];
        const result = await (name === 'catchUp'
          ? api[name](...args, 'head', noop, 'test')
          : api[name](...args, noop, 'test'));
        expect(result).toEqual(
          name === 'seamCatchUp'
            ? behind
              ? 'caught-up'
              : 'current'
            : behind
              ? { before: 'head', after: 'head', overlap: [], netChangeIntact: true }
              : null,
        );
        expect(gates).toBe(behind ? 2 : 1);
      });
  }
  for (const stopped of [true, false])
    it(`a review conflict ${stopped ? 'stops before' : 'reaches'} the dead letter`, async () => {
      const acts: string[] = [];
      let gates = 0;
      const api = loadFunctions(pipeline, ['reviewAndLand', 'catchUp'], {
        reviewCount: () => 0,
        sh: () => 'head',
        fetchBase: () => 'base',
        behindBase: () => ['file.ts'],
        staleAgainstBase: () => [],
        netChangeId: () => 'patch',
        move: noop,
        updateFromBase: () => false,
        // Gate 1 is reviewAndLand's own, on entry; the conflict's is the catch-up's third.
        yieldToStop: async () => {
          if (++gates === 4 && stopped) throw new RunStopping('stop');
        },
        deadLetter: () => acts.push('deadLetter'),
        mutate: () => acts.push('ready'),
      });
      const ctx = context(new FakeTracker(bot));
      ctx.knobs.maxReviewRounds = 3;
      const result = api.reviewAndLand(ctx, { number: 1, labels: [] }, '/fake', { pr: 7 }, 2, noop);
      if (stopped) await expect(result).rejects.toBeInstanceOf(RunStopping);
      else await result;
      expect(acts).toEqual(stopped ? [] : ['deadLetter']);
    });
  it('a conflict stop unwinds a rejected landing before the ready flip', async () => {
    const acts: string[] = [];
    let gates = 0;
    const api = loadFunctions(pipeline, ['land', 'catchUp'], {
      DEFAULT_MAX_POINTS: 2,
      sh: () => 'head',
      fetchBase: () => 'base',
      behindBase: () => ['file.ts'],
      staleAgainstBase: () => [],
      netChangeId: () => 'patch',
      move: noop,
      updateFromBase: () => false,
      // Gate 1 is land's own, on entry; the conflict's is the catch-up's third.
      yieldToStop: async () => {
        if (++gates === 4) throw new RunStopping('stop');
      },
      mutate: (_ctx: unknown, _why: string, argv: string[]) =>
        acts.push(argv.includes('--undo') ? 'draft' : 'ready'),
    });
    await expect(
      api.land(
        context(new FakeTracker(bot)),
        { number: 1 },
        7,
        [],
        { review: { decision: 'block' }, reviewedSha: 'head' },
        '/fake',
        noop,
      ),
    ).rejects.toBeInstanceOf(RunStopping);
    expect(acts).toEqual(['draft']);
  });
  it('a seam conflict stop returns no worker failure and counts no attempt', async () => {
    let gates = 0;
    const acts: string[] = [];
    const api = loadFunctions(pipeline, ['runWorker', 'seamCatchUp'], {
      placeWork: () => ({
        kind: 'prove',
        coded: { branch: 'fix/x', sha: 'head', gated: 'head' },
        sha: 'head',
        handoff: 'h',
      }),
      fetchBase: () => 'base',
      behindBase: () => ['file.ts'],
      updateFromBase: () => false,
      yieldToStop: async () => {
        if (++gates === 3) throw new RunStopping('stop');
      },
      recordAttempt: () => acts.push('attempt'),
      runProve: () => acts.push('prove'),
      move: noop,
    });
    await expect(
      api.runWorker(
        context(new FakeTracker(bot)),
        { number: 1, title: 't', labels: [] },
        '/fake',
        2,
      ),
    ).rejects.toBeInstanceOf(RunStopping);
    expect(acts).toEqual([]);
  });
});

describe('land hears a stop signal that arrived during a read', () => {
  const pipeline = '../../fix-github-issue/lib/pipeline.ts';
  type Scenario = {
    decision: 'block' | 'merge';
    /** What the stubbed catch-up returns. */
    caught?: 'conflict';
    /** Whether the merge boundary lets the loop merge, and whether a person waived it. */
    allowed?: boolean;
    waived?: boolean;
    /** The lane's head as it is read; anything but the reviewed commit ends the landing as stale. */
    head?: string;
    smoke?: boolean;
  };
  const ACTS: Record<string, string> = {
    ready: 'ready',
    comment: 'note',
    edit: 'park',
    merge: 'merge',
  };
  /**
   * Runs `land` with every stubbed read reported to `stop`. Answers with what `land` returned or
   * threw, and with the number of reads taken before each act began.
   */
  const landUnder = async (stop: ReturnType<typeof staleStop>, scenario: Scenario) => {
    const readsBefore: Record<string, number> = {};
    const act = (name: string) => {
      readsBefore[name] ??= stop.reads;
      stop.act(name);
    };
    const read =
      <T>(value: T) =>
      () => {
        stop.read();
        return value;
      };
    const ctx = context(new FakeTracker(bot));
    ctx.knobs.smokeTimeoutMinutes = 1;
    if (scenario.smoke) ctx.project.smokeCommand = 'boot';
    const api = loadFunctions(pipeline, ['land', 'landedOnUnseenBase'], {
      DEFAULT_MAX_POINTS: 2,
      MAX_BASE_REFRESHES: 2,
      isStopping: stop.isStopping,
      yieldToStop: stop.yieldToStop,
      RunStopping: stop.RunStopping,
      effectiveTouches: read(['code']),
      mergeAllowed: () => scenario.allowed ?? true,
      boundaryWaived: () => scenario.waived ?? false,
      waiverNoted: new Set<number>(),
      sh: (_ctx: unknown, argv: string[]) => {
        stop.read();
        if (argv[1] === 'rev-parse')
          return argv.at(-1) === 'origin/main' ? 'A' : (scenario.head ?? 'h');
        if (argv.includes('mergedAt')) return '2026-09-20T00:00:00Z';
        if (argv.includes('mergeCommit')) return 'merge-sha';
        if (argv.at(-1) === '.parents[0].sha') return 'A';
        return '';
      },
      catchUp: read(scenario.caught ?? null),
      pullRequestMatchesReview: async () => read(null)(),
      behindBase: read([]),
      behindBeyondNoise: read([]),
      requiresUpToDate: read(false),
      fetchBase: read('A'),
      checksOn: read({ names: ['ci'], passed: ['ci'] }),
      requiredStatusChecks: read(['ci']),
      awaitGreenChecks: async () => read(null)(),
      // A card move reads the board before it writes, so a signal can arrive during one too.
      move: read(undefined),
      liveGate: read({ ok: true }),
      trackerIo: noop,
      mutate: (_ctx: unknown, _why: string, argv: string[]) =>
        act(argv.includes('--undo') ? 'draft' : ACTS[argv[2]]),
      // The smoke command starts through the global, which a dependency of the same name shadows.
      Bun: {
        spawn: () => {
          act('smoke');
          return { stdout: null, stderr: null, exited: Promise.resolve(0), signalCode: null };
        },
      },
      SETSID: null,
      children: new Set(),
      killAgent: noop,
      followBase: noop,
      removeWorktree: () => 0,
      closeIssue: async () => {},
    });
    const outcome: unknown = await api
      .land(
        ctx,
        { number: 1 },
        7,
        ['code'],
        { review: { decision: scenario.decision }, reviewedSha: 'h' },
        '/fake',
        noop,
      )
      .catch((error: unknown) => error);
    return { outcome, readsBefore };
  };
  const sweeps: Array<{ name: string; scenario: Scenario; acts: string[] }> = [
    { name: 'a rejection', scenario: { decision: 'block' }, acts: ['draft'] },
    {
      name: 'a landing past the merge boundary',
      scenario: { decision: 'merge', allowed: false },
      acts: ['park'],
    },
    {
      name: 'a landing a person waived past the boundary',
      scenario: { decision: 'merge', allowed: false, waived: true, head: 'moved' },
      acts: ['note'],
    },
    {
      name: 'a landing the whole way to a merge with a smoke command',
      scenario: { decision: 'merge', smoke: true },
      acts: ['smoke', 'merge'],
    },
  ];
  for (const { name, scenario, acts } of sweeps)
    it(`${name} takes no act after a signal during any read before it`, async () => {
      // The control: with no signal the scenario reaches each act, and reads on the way.
      const control = staleStop();
      const reached = await landUnder(control, scenario);
      expect(control.acts.slice(0, acts.length)).toEqual(acts);
      const last = acts.at(-1) as string;
      const beforeLast = reached.readsBefore[last];
      // K is every read of the run, or, on the way to a merge, every read before it began.
      const K = last === 'merge' ? beforeLast : control.reads;
      expect(K).toBeGreaterThan(0);
      // Reads separate the acts, so the sweep lands a signal between them as well as before them.
      for (let i = 1; i < acts.length; i++)
        expect(reached.readsBefore[acts[i]]).toBeGreaterThan(reached.readsBefore[acts[i - 1]]);
      for (let n = 0; n <= K; n++) {
        const stop = staleStop(n);
        const { outcome } = await landUnder(stop, scenario);
        expect(stop.late).toEqual([]);
        // A signal that arrived before the last act stops the landing; one after it changes nothing.
        if (n <= beforeLast) expect(outcome).toBeInstanceOf(RunStopping);
        else expect(outcome).toEqual(reached.outcome);
      }
    });
  it('a rejection that would conflict flips nothing when the signal came before land was called', async () => {
    const scenario: Scenario = { decision: 'block', caught: 'conflict' };
    const control = staleStop();
    expect((await landUnder(control, scenario)).outcome).toEqual({
      dlq: 'the branch conflicts with main',
    });
    expect(control.acts).toEqual(['draft', 'ready']);
    const stop = staleStop(0);
    expect((await landUnder(stop, scenario)).outcome).toBeInstanceOf(RunStopping);
    expect(stop.acts).toEqual([]);
  });
});

describe('the frame around a lane hears a stop signal that arrived during a read', () => {
  const pipeline = '../../fix-github-issue/lib/pipeline.ts';
  const resume = '../../fix-github-issue/lib/resume.ts';
  type Frame = 'fixIssue' | 'redriveIssue' | 'resumeStranded';
  type Scenario = {
    /** Whether the pull request a redrive continues is ready, so the redrive returns it to draft. */
    ready?: boolean;
    /** What the step inside the frame does after its read: throw as a failed read does, or meet a gate. */
    step: 'throws' | 'gates';
  };
  /**
   * Runs one frame over the real `recordThrow`, with every stubbed read reported to `stop`. The
   * step the frame guards (`workIssue`, or `reviewAndLand`) puts the card in a landing lane, reads,
   * and then throws or meets a gate. Answers with what the frame returned, the reads taken before
   * the draft flip, and the reads taken through the step's own.
   */
  const frameUnder = async (
    stop: ReturnType<typeof staleStop>,
    frame: Frame,
    scenario: Scenario,
  ) => {
    let beforeDraft: number | undefined;
    let throughStep = 0;
    const read =
      <T>(value: T) =>
      () => {
        stop.read();
        return value;
      };
    const ctx = context(new FakeTracker(bot));
    const issue = { number: 1, title: 'issue', labels: [] };
    const step = async () => {
      api.move(ctx, issue, 'F3');
      stop.read();
      throughStep = stop.reads;
      if (scenario.step === 'throws') throw new Error('the checks could not be read');
      await stop.yieldToStop('settle a landing');
      return { outcome: 'merged' };
    };
    const shared = {
      trackerIo: noop,
      liveGate: read({ ok: true }),
      claim: async () => read({ release: noop })(),
      keepClaimed: () => noop,
      inFlight: new Map(),
      isStopping: stop.isStopping,
      yieldToStop: stop.yieldToStop,
      RunStopping: stop.RunStopping,
      reviewAndLand: step,
      retireLane: () => stop.act('retireLane'),
    };
    const source = readFileSync(new URL(pipeline, import.meta.url), 'utf8');
    const api = loadFunctions(
      pipeline,
      ['phaseOfLane', 'move', 'recordThrow', 'fixIssue', 'redriveIssue'],
      {
        ...shared,
        DEFAULT_MAX_POINTS: 2,
        ceilingFor: (_labels: unknown, _points: unknown, ceiling: number) => ceiling,
        labelPoints: () => null,
        assertDistinctMakers: noop,
        worktreeFor: read('/fake'),
        worktreeAtPullRequest: read('/fake'),
        isDraft: read(!scenario.ready),
        mutate: (_ctx: unknown, _why: string, argv: string[]) => {
          if (!argv.includes('--undo')) throw new Error(`unexpected write: ${argv.join(' ')}`);
          beforeDraft = stop.reads;
          stop.act('draft');
        },
        sh: read('h'),
        catchUp: read(null),
        runWorker: async () => read({ verdict: 'fixed', reason: 'proved', pr: 7 })(),
        settleTerminalVerdict: async () => null,
        workIssue: step,
        // Read only by `recordThrow`, after the catch block's yield: a signal there is not claimed.
        openPullFor: read(7),
        deadLetter: (_ctx: unknown, _issue: unknown, phase: string) => {
          stop.act(`deadLetter:${phase}`);
          return { outcome: 'dlq' };
        },
        countFailure: () => {
          stop.act('countFailure');
          return { outcome: 'failed' };
        },
      },
      `const lastLane = new Map();\n${source.match(/^const laneKeyOf = [\s\S]*?;$/m)![0]}\n`,
    );
    let outcome: unknown;
    if (frame === 'fixIssue') outcome = await api.fixIssue(ctx, issue);
    else if (frame === 'redriveIssue')
      outcome = await api.redriveIssue(ctx, issue, { number: 7, branch: 'fix-1' }, null);
    else
      await loadFunctions(resume, ['resumeStranded'], {
        ...shared,
        pool: async (items: unknown[], _width: number, work: (item: unknown) => Promise<void>) => {
          for (const item of items) await work(item);
        },
        existsSync: read(true),
        parkForInspection: noop,
        recordThrow: api.recordThrow,
      }).resumeStranded(ctx, [{ issue, cwd: '/fake', result: { pr: 7 } }], 1, 2);
    return { outcome, beforeDraft, throughStep };
  };

  it('a redrive of a ready pull request flips nothing to draft after a signal during any read before the flip', async () => {
    const scenario: Scenario = { ready: true, step: 'gates' };
    // The control: with no signal the redrive reaches the flip, reads on the way, and lands.
    const control = staleStop();
    const reached = await frameUnder(control, 'redriveIssue', scenario);
    expect(control.acts).toEqual(['draft', 'retireLane']);
    expect(reached.outcome).toEqual({ outcome: 'merged' });
    const beforeDraft = reached.beforeDraft as number;
    expect(beforeDraft).toBeGreaterThan(0);
    const K = control.reads;
    expect(K).toBeGreaterThan(beforeDraft);
    for (let n = 0; n <= K; n++) {
      const stop = staleStop(n);
      const { outcome } = await frameUnder(stop, 'redriveIssue', scenario);
      expect(stop.late).toEqual([]);
      // A signal during the `isDraft` read or an earlier one leaves the pull request ready; a later
      // one finds it already draft, and the lane is stopped and kept either way.
      expect(stop.acts).toEqual(n <= beforeDraft ? [] : ['draft']);
      expect(outcome).toMatchObject({ outcome: 'stopped' });
    }
  });

  for (const frame of ['fixIssue', 'redriveIssue', 'resumeStranded'] as const)
    it(`${frame}: a read that throws under the signal settles as stopped, and the lane is kept`, async () => {
      const scenario: Scenario = { step: 'throws' };
      // The control: with no signal the same throw reaches the landing dead letter, and the lane goes.
      const control = staleStop();
      const reached = await frameUnder(control, frame, scenario);
      expect(control.acts).toEqual(['deadLetter:landing', 'retireLane']);
      if (frame !== 'resumeStranded') expect(reached.outcome).toEqual({ outcome: 'dlq' });
      // K is every read through the one that throws; a later one is `recordThrow`'s own.
      const K = reached.throughStep;
      expect(K).toBeGreaterThan(0);
      for (let n = 0; n <= K; n++) {
        const stop = staleStop(n);
        const { outcome } = await frameUnder(stop, frame, scenario);
        // No dead letter, no counted attempt, and no retired lane.
        expect(stop.acts).toEqual([]);
        if (frame !== 'resumeStranded') expect(outcome).toMatchObject({ outcome: 'stopped' });
      }
    });

  for (const frame of ['fixIssue', 'redriveIssue'] as const)
    it(`${frame}: a gate that refuses settles as stopped, and the lane is kept`, async () => {
      const scenario: Scenario = { step: 'gates' };
      const control = staleStop();
      const reached = await frameUnder(control, frame, scenario);
      expect(reached.outcome).toEqual({ outcome: 'merged' });
      expect(control.acts).toEqual(['retireLane']);
      const K = reached.throughStep;
      expect(K).toBeGreaterThan(0);
      for (let n = 0; n <= K; n++) {
        const stop = staleStop(n);
        const { outcome } = await frameUnder(stop, frame, scenario);
        expect(stop.acts).toEqual([]);
        expect(outcome).toMatchObject({ outcome: 'stopped' });
      }
    });
});
