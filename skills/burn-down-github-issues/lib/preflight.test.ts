import '../../../test/no-real-gh.preload.ts';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { topLevelFunction } from '../../../test/source-shape.ts';
import type { Context } from '../../fix-github-issue/lib/context.ts';
import { refillingPool } from '../../fix-github-issue/lib/pool.ts';
import { reportPreflight } from './preflight.ts';

const HEAD = '1111111111111111111111111111111111111111';
const MERGE = '2222222222222222222222222222222222222222';
const STALE = '3333333333333333333333333333333333333333';
const SUITES_JQ =
  '{total: .total_count, seen: (.check_suites | length)}, (.check_suites[] | {app: (.app.slug // "unknown app"), runs: .latest_check_runs_count})';

type SuiteRow = { app: string; runs: number; status: string };

/** `gh api --paginate --jq` output: each page's tally, then its suites, one object to a line. */
function suitePages(pages: SuiteRow[][], total = pages.flat().length): string {
  return pages
    .flatMap((page) => [{ total, seen: page.length }, ...page])
    .map((row) => JSON.stringify(row))
    .join('\n');
}

/** The idle-suite reads: no merged pull request unless a test says otherwise. */
type IdleReads = { listed?: string[]; merged?: unknown[] | Error; suites?: string | Error };

function fixture(
  protection: string[] | Error,
  requiredChecks: string[] = [],
  checks = 'required',
  idle: IdleReads = {},
) {
  const messages: string[] = [];
  const reads: string[][] = [];
  const ctx = {
    project: { repo: 'fixture/project', baseBranch: 'release' },
    knobs: { requiredChecks, checks, idleCheckSuiteApps: idle.listed },
    dryRun: true,
    log: (message: string) => messages.push(message),
  } as unknown as Context;
  const io = {
    say: ctx.log,
    read: (argv: string[]) => {
      reads.push(argv);
      if (argv[1] === 'pr') {
        expect(argv).toEqual([
          'gh',
          'pr',
          'list',
          '-R',
          'fixture/project',
          '--state',
          'merged',
          '--search',
          'sort:updated-desc',
          '--limit',
          '100',
          '--json',
          'number,headRefOid,mergedAt',
        ]);
        if (idle.merged instanceof Error) throw idle.merged;
        return JSON.stringify(idle.merged ?? []);
      }
      if (argv[2] === '--paginate') {
        // The head of the merged pull request, never its merge commit; no filter on suite status.
        expect(argv).toEqual([
          'gh',
          'api',
          '--paginate',
          `repos/fixture/project/commits/${HEAD}/check-suites?per_page=100`,
          '--jq',
          SUITES_JQ,
        ]);
        if (idle.suites === undefined) throw new Error('a test read suites it did not supply');
        if (idle.suites instanceof Error) throw idle.suites;
        return idle.suites;
      }
      expect(argv).toEqual([
        'gh',
        'api',
        'repos/fixture/project/branches/release/protection/required_status_checks',
        '--jq',
        '[.contexts[]?, .checks[]?.context] | unique',
      ]);
      if (protection instanceof Error) throw protection;
      return JSON.stringify(protection);
    },
  };
  return { ctx, io, messages, reads };
}

describe('landing preflight', () => {
  for (const [name, protection, configured, expected] of [
    ['protection only', ['build'], [], ['build']],
    ['config only', [], ['test'], ['test']],
    [
      'overlapping union',
      ['build', 'test', 'build'],
      ['test', 'lint', 'lint'],
      ['test', 'lint', 'build'],
    ],
  ] as const) {
    it(name, () => {
      const f = fixture([...protection], [...configured]);
      reportPreflight(f.ctx, f.io);
      expect(f.messages[1]).toEndWith(JSON.stringify(expected));
      expect(f.messages).toHaveLength(3);
      expect(f.messages[2]).toStartWith('Candidates for idleCheckSuiteApps: unavailable');
      expect(f.reads).toHaveLength(2);
    });
  }

  it('names the empty list and both remedies in required mode', () => {
    const f = fixture([]);
    reportPreflight(f.ctx, f.io);
    expect(f.messages[1]).toEndWith('[]');
    expect(f.messages[2]).toContain('required landing check list is empty');
    expect(f.messages[2]).toContain(
      'Configure requiredChecks or required status checks on base release',
    );
  });

  it('uses the landing fallback when protection is unavailable', () => {
    const f = fixture(new Error('no protection or no read access'), ['build']);
    reportPreflight(f.ctx, f.io);
    expect(f.messages[1]).toEndWith('["build"]');
  });

  it('reports none mode without the required-mode warning', () => {
    const f = fixture([], [], 'none');
    reportPreflight(f.ctx, f.io);
    expect(f.messages.join('\n')).not.toContain('WARNING');
    expect(f.messages[2]).toContain('gate is disabled');
  });
});

describe('idle check-suite app candidates', () => {
  const scanned = `on head ${HEAD} of merged pull request #12): `;
  const candidateLines = (messages: string[]) =>
    messages.filter((line) => line.startsWith('Candidates for idleCheckSuiteApps'));

  it('names each unlisted app with a zero-run suite on the merged head, across every page', () => {
    const f = fixture(['build'], [], 'required', {
      listed: ['expo'],
      merged: [{ number: 12, headRefOid: HEAD, mergeCommit: { oid: MERGE } }],
      suites: suitePages([
        [
          { app: 'codecov', runs: 0, status: 'queued' },
          { app: 'expo', runs: 0, status: 'queued' },
          { app: 'github-actions', runs: 3, status: 'completed' },
          { app: 'codecov', runs: 0, status: 'queued' },
          { app: 'mixed-app', runs: 2, status: 'completed' },
        ],
        [
          { app: 'renovate', runs: 0, status: 'completed' },
          { app: 'mixed-app', runs: 0, status: 'queued' },
          { app: 'github-actions', runs: 1, status: 'in_progress' },
        ],
      ]),
    });
    reportPreflight(f.ctx, f.io);
    expect(f.messages[1]).toEndWith('["build"]');
    expect(candidateLines(f.messages)).toHaveLength(1);
    expect(f.messages[2]).toEndWith(`${scanned}["codecov","renovate","mixed-app"]`);
    expect(f.messages[3]).toContain('advice from one commit, not proof');
    expect(f.messages[3]).toContain('The config was not changed');
    expect(f.messages).toHaveLength(4);
    expect(f.reads).toHaveLength(3);
    expect(f.reads.flat().join(' ')).not.toContain(MERGE);
    expect(f.ctx.knobs.idleCheckSuiteApps).toEqual(['expo']);
  });

  it('scans the latest merge, not the newest created or the first listed pull request', () => {
    // #7 was opened first and merged last. #12 and #9 were opened after it and merged months ago.
    const f = fixture(['build'], [], 'required', {
      merged: [
        {
          number: 12,
          headRefOid: STALE,
          createdAt: '2026-09-01T10:00:00Z',
          mergedAt: '2026-09-02T10:00:00Z',
        },
        {
          number: 7,
          headRefOid: HEAD,
          createdAt: '2026-03-01T10:00:00Z',
          mergedAt: '2026-12-20T10:00:00Z',
        },
        {
          number: 9,
          headRefOid: STALE,
          createdAt: '2026-06-01T10:00:00Z',
          mergedAt: '2026-06-03T10:00:00Z',
        },
      ],
      suites: suitePages([[{ app: 'codecov', runs: 0, status: 'queued' }]]),
    });
    reportPreflight(f.ctx, f.io);
    expect(f.reads).toHaveLength(3);
    expect(f.reads[2][3]).toBe(`repos/fixture/project/commits/${HEAD}/check-suites?per_page=100`);
    expect(f.reads.flat().join(' ')).not.toContain(STALE);
    expect(f.messages[2]).toEndWith(`on head ${HEAD} of merged pull request #7): ["codecov"]`);
  });

  it('reports a scan that found none as an empty list, with no advice', () => {
    const f = fixture(['build'], [], 'required', {
      listed: ['codecov'],
      merged: [{ number: 12, headRefOid: HEAD }],
      suites: suitePages([
        [
          { app: 'codecov', runs: 0, status: 'queued' },
          { app: 'github-actions', runs: 1, status: 'completed' },
        ],
      ]),
    });
    reportPreflight(f.ctx, f.io);
    expect(f.messages[2]).toEndWith(`${scanned}[]`);
    expect(f.messages).toHaveLength(3);
  });

  it('scans in none mode too, after the disabled-gate line', () => {
    const f = fixture([], [], 'none', {
      merged: [{ number: 12, headRefOid: HEAD }],
      suites: suitePages([[{ app: 'codecov', runs: 0, status: 'queued' }]]),
    });
    reportPreflight(f.ctx, f.io);
    expect(f.messages[2]).toContain('gate is disabled');
    expect(f.messages[3]).toEndWith(`${scanned}["codecov"]`);
  });

  for (const [name, idle, why, reads] of [
    ['no merged pull request', { merged: [] }, 'has no merged pull request to inspect', 2],
    [
      'a failed pull request read',
      { merged: new Error('HTTP 502') },
      'the merged pull requests of fixture/project cannot be read',
      2,
    ],
    [
      'a failed suite read',
      { merged: [{ number: 12, headRefOid: HEAD }], suites: new Error('HTTP 502') },
      `the check suites on head ${HEAD} of merged pull request #12 cannot be read in full`,
      3,
    ],
    [
      'a suite read that stops short of the total',
      {
        merged: [{ number: 12, headRefOid: HEAD }],
        suites: suitePages([[{ app: 'github-actions', runs: 1, status: 'completed' }]], 2),
      },
      'cannot be read in full',
      3,
    ],
    [
      'a suite read with no page tally',
      { merged: [{ number: 12, headRefOid: HEAD }], suites: '' },
      'cannot be read in full',
      3,
    ],
  ] as const) {
    it(`reports ${name} as unavailable, not as a scan with no candidates`, () => {
      const f = fixture(['build'], [], 'required', idle as IdleReads);
      reportPreflight(f.ctx, f.io);
      expect(f.messages[1]).toEndWith('["build"]');
      expect(candidateLines(f.messages)).toEqual([f.messages[2]]);
      expect(f.messages[2]).toStartWith('Candidates for idleCheckSuiteApps: unavailable; ');
      expect(f.messages[2]).toContain(why);
      expect(f.messages[2]).toContain('not a finding of no candidates');
      expect(f.messages[2]).not.toContain('[]');
      expect(f.messages).toHaveLength(3);
      expect(f.reads).toHaveLength(reads);
    });
  }
});

// Exercise the command's actual main body with explicit boundaries, as in pressure.test.ts.
// Unknown dependencies fail rather than reaching a live tracker or starting a process.
async function dryRunMain(f: ReturnType<typeof fixture>, backlog: Array<{ number: number }>) {
  const source = readFileSync(new URL('../loop.ts', import.meta.url), 'utf8');
  const body = topLevelFunction(source, 'async function main():');
  const noop = () => {};
  const seat = (engine: string) => ({ engine });
  const deps = {
    CLOSURE_PROBE: null,
    teeConsole: noop,
    join,
    RUN_DIR: '.',
    step: noop,
    PROJECT: { name: 'fixture' },
    BASE: 'release',
    CONFIG: { concurrency: 1 },
    MAX_POINTS: 2,
    SEATS: {
      appraiser: seat('a'),
      confirmer: seat('b'),
      worker: seat('a'),
      reviewer: seat('b'),
      carver: seat('a'),
      carveConfirmer: seat('b'),
    },
    SEATING: { picks: ['worker a', 'reviewer b'] },
    seatLabel: (s: { engine: string }) => s.engine,
    DRY_RUN: true,
    ctx: f.ctx,
    log: f.io.say,
    reportPreflight: (ctx: Context) => reportPreflight(ctx, f.io),
    claimLock: () => noop,
    startPulse: () => noop,
    SILENT: true,
    PULSE_MINUTES: 5,
    process: { pid: 1, on: noop },
    installStopHandler: noop,
    FLOOR_MODE: null,
    FLOOR: null,
    BOARD: null,
    ensureLabels: noop,
    CARVING: { sweep: noop },
    allIssues: () => backlog,
    // A placement, as `main` reads one: a map from the issue number to its card, here unsized.
    placeBacklog: async (issues: Array<{ number: number }>) =>
      new Map(
        issues.map((issue) => [
          issue.number,
          { lane: 'A1', why: 'unsized', issue: { ...issue, labels: [] } },
        ]),
      ),
    SKIP_APPRAISAL: true,
    LIMIT: 2,
    selectCandidates: () => [],
    pulse: noop,
    ADMISSION: {
      start: noop,
      see: noop,
      take: () => ({ taken: [], over: [] }),
      dispatched: new Set<number>(),
      admit: async () => [],
    },
    CONCURRENCY: 1,
    refillingPool,
    isStopping: () => false,
  };
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(body);
  await new Function(...Object.keys(deps), `${js}\nreturn main();`)(...Object.values(deps));
}

it('the command reports before selection, including an empty backlog, without mutations or seats', async () => {
  for (const backlog of [[], [{ number: 1 }]]) {
    const f = fixture(['build'], [], 'required', {
      merged: [{ number: 12, headRefOid: HEAD }],
      suites: suitePages([[{ app: 'codecov', runs: 0, status: 'queued' }]]),
    });
    await dryRunMain(f, backlog);
    expect(f.reads.map((argv) => argv.slice(1, 3))).toEqual([
      ['api', 'repos/fixture/project/branches/release/protection/required_status_checks'],
      ['pr', 'list'],
      ['api', '--paginate'],
    ]);
    expect(f.messages.some((line) => line.endsWith('["build"]'))).toBe(true);
    expect(f.messages.some((line) => line.endsWith('["codecov"]'))).toBe(true);
    expect(f.messages.some((line) => line.startsWith('nothing in Ready'))).toBe(true);
  }
});
