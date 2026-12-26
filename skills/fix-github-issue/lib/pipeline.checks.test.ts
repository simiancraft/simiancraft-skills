import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { Context } from './context.ts';
import { awaitGreenChecks, reviewedChecks } from './pipeline.ts';
import {
  beginStop,
  RunStopping,
  resetStop,
  sh,
  TRANSPORT_WINDOW_MS,
  TransportFailure,
} from './shell.ts';

type Check = {
  name: string;
  conclusion: string;
  status?: string;
  detailsUrl?: string;
  startedAt?: string;
};

type Suite = { app: string; runs: number };

/** A suite as the tracker lists it on a page of a head's check suites. */
const listed = (status: string, app: string | null, runs: number) => ({
  status,
  app: app === null ? null : { slug: app },
  latest_check_runs_count: runs,
});
/** A page of that list: the count GitHub reports for the whole head, and this page's suites. */
const page = (total: number, suites: ReturnType<typeof listed>[]) => ({
  total_count: total,
  check_suites: suites,
});
/**
 * What the check-suites read prints for a head with these suites open: every page in one array.
 * One page here, and a completed suite beside the open ones, as on any head whose checks ran.
 */
const pagesOf = (open: Suite[]) =>
  JSON.stringify([
    page(open.length + 1, [
      listed('completed', 'finished-ci', 1),
      ...open.map((s) => listed('queued', s.app, s.runs)),
    ]),
  ]);

/** A pull request whose checks appear on a schedule, on a clock the test owns. `openSuites` answers the check-suite read with the suites still open. */
function world(
  checks: 'required' | 'none',
  schedule: (clock: number) => Check[],
  options: {
    timeoutMinutes?: number;
    openSuites?: (clock: number) => Suite[] | string;
    idleApps?: string[];
    stuckMinutes?: number;
    /** The pull request's state and head at a moment; an open one at the landing head when unset. */
    pull?: (clock: number) => { state: string; headRefOid?: string };
  } = {},
) {
  let clock = 0;
  const asked: string[][] = [];
  const ctx = {
    project: { repo: 'o/r' },
    knobs: {
      checksTimeoutMinutes: options.timeoutMinutes ?? 10,
      checks,
      idleCheckSuiteApps: options.idleApps,
      stuckCheckMinutes: options.stuckMinutes,
    },
  } as unknown as Context;
  const io = {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    read: (argv: string[]) => {
      asked.push(argv);
      return argv[1] === 'api'
        ? ((raw) => (typeof raw === 'string' ? raw : pagesOf(raw)))(
            options.openSuites?.(clock) ?? [],
          )
        : JSON.stringify({
            headRefOid: 'landing',
            statusCheckRollup: schedule(clock),
            ...options.pull?.(clock),
          });
    },
  };
  return { ctx, io, waited: () => clock, asked };
}
const GREEN = { name: 'build', conclusion: 'SUCCESS' };
const suite = (app: string, runs: number): Suite => ({ app, runs });
/** A check run as the rollup shows it before it has a conclusion: queued, in progress, or waiting. */
const run = (name: string, status: string, id = 1): Check => ({
  name,
  status,
  conclusion: '',
  detailsUrl: `https://checks.example/runs/${id}`,
});

/** Start times as the rollup gives them: a run's own, and that of a run that replaced it. */
const CREATED = '2026-01-01T00:00:00Z';
const REPLACED = '2026-01-01T00:04:00Z';

const EXPECT = { sha: 'landing', required: ['build'] };

describe('the build gate', () => {
  let spawn: ReturnType<typeof spyOn> | undefined;
  afterEach(() => {
    resetStop();
    spawn?.mockRestore();
  });

  it('stops waiting within a second of a stop, so the lane can release its claim before the run exits', async () => {
    const w = world('required', () => [{ name: 'build', conclusion: '' }]);
    const sleep = w.io.sleep;
    w.io.sleep = async (ms) => {
      await sleep(ms);
      if (w.waited() >= 60_000) beginStop();
    };
    await expect(awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).rejects.toThrow(RunStopping);
    expect(w.waited()).toBeLessThanOrEqual(61_000);
  });

  it('ends the wait on the first poll that finds the pull request merged, whatever its checks say', async () => {
    const said: string[] = [];
    const w = world('required', () => [{ name: 'build', conclusion: '' }], {
      timeoutMinutes: 30,
      pull: (clock) => ({ state: clock >= 90_000 ? 'MERGED' : 'OPEN' }),
    });
    expect(await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).toEqual({
      ended: 'MERGED',
      head: 'landing',
    });
    // Polled every thirty seconds while the check ran: merged was seen at the poll after it happened.
    expect(w.waited()).toBe(90_000);
    expect(said).toHaveLength(3);
    // The state is part of every poll's read of the pull request.
    const polls = w.asked.filter((argv) => argv[1] === 'pr');
    expect(polls).toHaveLength(4);
    for (const argv of polls)
      expect(argv).toEqual([
        'gh',
        'pr',
        'view',
        '1',
        '--json',
        'statusCheckRollup,headRefOid,state',
      ]);
  });

  it('reports the head a merged pull request was merged at, even one the landing never held', async () => {
    const w = world('required', () => [{ name: 'build', conclusion: 'FAILURE' }], {
      pull: () => ({ state: 'MERGED', headRefOid: 'pushed-by-a-person' }),
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toEqual({
      ended: 'MERGED',
      head: 'pushed-by-a-person',
    });
    expect(w.waited()).toBe(0);
  });

  it('keeps waiting on a pull request that is open, and on one whose state the read does not give', async () => {
    for (const pull of [() => ({ state: 'OPEN' }), undefined]) {
      const w = world('required', (clock) => (clock >= 60_000 ? [GREEN] : []), { pull });
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
      expect(w.waited()).toBe(60_000);
    }
  });

  it('never calls an empty list green, however long it stays empty', async () => {
    const w = world('required', () => []);
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'have not registered',
    );
    expect(w.waited()).toBe(10 * 60_000);
  });

  it('refuses outright when nothing names the checks a landing must pass', async () => {
    const w = world('required', () => [GREEN]);
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, { sha: 'landing' }, w.io)).toContain(
      'nothing names the checks',
    );
    expect(w.waited()).toBe(0);
  });

  it('sees a check that registers late and fails', async () => {
    const w = world('required', (clock) =>
      clock >= 120_000 ? [{ name: 'build', conclusion: 'FAILURE' }] : [],
    );
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'checks failed: build',
    );
  });

  it('waits for every expected check, so one fast green check cannot stand in for a slower one', async () => {
    const w = world('required', (clock) =>
      clock >= 60_000 ? [GREEN, { name: 'integration', conclusion: 'FAILURE' }] : [GREEN],
    );
    expect(
      await awaitGreenChecks(
        w.ctx,
        1,
        () => {},
        { sha: 'landing', required: ['build'], names: ['build', 'integration'] },
        w.io,
      ),
    ).toContain('checks failed: integration');
  });

  it('refuses a list that only the reviewed head names: a fast review sees a partial list too', async () => {
    const w = world('required', () => [GREEN]);
    expect(
      await awaitGreenChecks(w.ctx, 1, () => {}, { sha: 'landing', names: ['build'] }, w.io),
    ).toContain('nothing names the checks');
  });

  it('takes the expected checks from the config as well', async () => {
    const w = world('required', (clock) =>
      clock >= 60_000 ? [GREEN, { name: 'integration', conclusion: 'FAILURE' }] : [GREEN],
    );
    (w.ctx.knobs as { requiredChecks?: string[] }).requiredChecks = ['integration'];
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'checks failed: integration',
    );
  });

  it('waits for a check suite that has a run in it', async () => {
    const said: string[] = [];
    const w = world('required', () => [GREEN], {
      openSuites: (clock) => (clock < 300_000 ? [suite('github-actions', 1)] : []),
    });
    expect(await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBeGreaterThanOrEqual(300_000);
    expect(said[0]).toContain('have not finished: github-actions;');
  });

  it('waits out a suite with no run in it that nobody wrote down, and names the knob', async () => {
    const w = world('required', () => [GREEN], { openSuites: () => [suite('netlify', 0)] });
    const refusal = await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io);
    expect(refusal).toContain(
      'netlify (no run in it; an app that runs nothing here belongs in idleCheckSuiteApps)',
    );
    expect(refusal).toContain('after 10 minutes');
  });

  it('passes over a listed app whose suite has no run in it, and says so once per app', async () => {
    const said: string[] = [];
    const w = world('required', () => [GREEN], {
      openSuites: () => [suite('netlify', 0), suite('codecov', 0)],
      idleApps: ['netlify', 'codecov'],
    });
    expect(await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBe(0);
    expect(said.map((m) => /^the (\S+) check suite/.exec(m)?.[1])).toEqual(['netlify', 'codecov']);
  });

  it('holds for a listed app once its suite has a run, when that run registers while the gate still waits', async () => {
    // Idle for six minutes beside a running suite, then its first run registers. Seen only because the
    // gate was still waiting on the other suite; a first run after the gate has passed is not detected.
    const w = world('required', () => [GREEN], {
      idleApps: ['slow-ci'],
      openSuites: (clock) =>
        clock < 360_000
          ? [suite('slow-ci', 0), suite('github-actions', 1)]
          : clock < 480_000
            ? [suite('slow-ci', 1)]
            : [],
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBeGreaterThanOrEqual(480_000);
  });

  it('reads every page: a holding suite on the page after thirty idle ones still holds', async () => {
    const idle = Array.from({ length: 30 }, (_, i) => suite(`idle-${i}`, 0));
    const w = world('required', () => [GREEN], {
      idleApps: idle.map((s) => s.app),
      openSuites: () =>
        JSON.stringify([
          page(
            31,
            idle.map((s) => listed('queued', s.app, s.runs)),
          ),
          page(31, [listed('in_progress', 'page-two-ci', 1)]),
        ]),
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'have not finished: page-two-ci,',
    );
  });

  it('asks the tracker for every page of suites, whole: under --jq gh prints no status for an HTML error page', async () => {
    const w = world('required', () => [GREEN]);
    const asked: string[][] = [];
    const read = w.io.read;
    w.io.read = (argv) => {
      asked.push(argv);
      return read(argv);
    };
    await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io);
    const suites = asked.find((argv) => argv.some((a) => a.includes('/check-suites')));
    expect(suites).toEqual([
      'gh',
      'api',
      '--paginate',
      '--slurp',
      'repos/o/r/commits/landing/check-suites?per_page=100',
    ]);
  });

  const DONE = listed('completed', 'finished-ci', 1);
  for (const [what, raw] of [
    ['not JSON', 'NaN'],
    ['nothing at all', ''],
    ['no page', '[]'],
    ['one page that is not in a list of pages', JSON.stringify(page(1, [DONE]))],
    ['a page with no list of suites', '[{"total_count":0}]'],
    [
      'a suite with no run count',
      JSON.stringify([page(1, [{ status: 'queued', app: { slug: 'x' } }] as never)]),
    ],
    [
      'a suite whose app has no name in text',
      JSON.stringify([page(1, [{ ...listed('queued', 'x', 0), app: { slug: 7 } }] as never)]),
    ],
    ['fewer suites than GitHub counted', JSON.stringify([page(40, [DONE])])],
    ['more suites than GitHub counted', JSON.stringify([page(1, [DONE, DONE])])],
    ['pages that disagree on the total', JSON.stringify([page(2, [DONE]), page(3, [DONE])])],
  ] as const) {
    it(`waits on suite data it cannot read (${what}), and never assumes it complete`, async () => {
      const w = world('required', () => [GREEN], { openSuites: () => raw, idleApps: ['x'] });
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain('cannot be read');
    });
  }

  it('passes over every completed suite, on every page, and lands with none open', async () => {
    const w = world('required', () => [GREEN], {
      openSuites: () => JSON.stringify([page(3, [DONE, DONE]), page(3, [DONE])]),
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBe(0);
  });

  it('waits on an open suite whose app the tracker does not name, as an unknown app', async () => {
    const w = world('required', () => [GREEN], {
      openSuites: () => JSON.stringify([page(2, [DONE, listed('queued', null, 0)])]),
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'have not finished: unknown app (no run in it;',
    );
  });

  const node = (name: string, conclusion: string) => ({ name, conclusion });

  it('does not land on a required check that was only ever skipped: no check ran', async () => {
    // A run made while the pull request was a draft reports every job as skipped. The name is
    // present, nothing failed, and nothing is pending; nothing was checked either.
    const w = world('required', () => [node('build', 'SKIPPED')]);
    const refusal = await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io);
    expect(refusal).toContain('no check has reached a verdict under: build (skipped)');
    expect(w.waited()).toBe(10 * 60_000);
  });

  it('waits out a cancelled required check instead of refusing at once, and lands when its rerun passes', async () => {
    // The live case: the repository cancelled the ready-for-review run, and the draft-time run is all skipped.
    const said: string[] = [];
    const w = world('required', (clock) =>
      clock < 120_000
        ? [node('build', 'CANCELLED'), node('build', 'SKIPPED')]
        : [node('build', 'CANCELLED'), node('build', 'SKIPPED'), node('build', 'SUCCESS')],
    );
    expect(await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBeGreaterThanOrEqual(120_000);
    expect(said[0]).toContain('build (cancelled and skipped)');
  });

  it('refuses a cancelled required check that nothing reruns, and says cancelled', async () => {
    const w = world('required', () => [node('build', 'CANCELLED')]);
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'build (cancelled), after 10 minutes',
    );
  });

  it('lands on a required check that passed beside a skipped node of the same name', async () => {
    const w = world('required', () => [node('build', 'SKIPPED'), node('build', 'SUCCESS')]);
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBe(0);
  });

  it('lands past a job that is skipped on every pull request by design, though the reviewed head carried it', async () => {
    // A release or a deploy job: `if: push to main`. It is on the reviewed head, skipped there too,
    // so it arrives in `names`; only the written list says which checks must have passed.
    const w = world('required', () => [
      GREEN,
      node('Release', 'SKIPPED'),
      node('Deploy to GitHub Pages', 'SKIPPED'),
    ]);
    expect(
      await awaitGreenChecks(
        w.ctx,
        1,
        () => {},
        {
          sha: 'landing',
          required: ['build'],
          names: ['build', 'Release', 'Deploy to GitHub Pages'],
          passedAtReview: ['build'],
        },
        w.io,
      ),
    ).toBeNull();
    expect(w.waited()).toBe(0);
  });

  it('waits on a check that passed for the reviewer and is only skipped on the head that would land', async () => {
    // Nobody wrote `integration` down, but the approval counted on it: it ran and passed at review.
    // Skipped now, it has stopped running, which a job skipped by design never did.
    const w = world('required', () => [
      GREEN,
      node('integration', 'SKIPPED'),
      node('Release', 'SKIPPED'),
    ]);
    const refusal = await awaitGreenChecks(
      w.ctx,
      1,
      () => {},
      {
        sha: 'landing',
        required: ['build'],
        names: ['build', 'integration', 'Release'],
        passedAtReview: ['build', 'integration'],
      },
      w.io,
    );
    expect(refusal).toContain('no check has reached a verdict under: integration (skipped)');
    expect(refusal).not.toContain('Release');
  });

  it('still waits on a skipped check the config names, even beside one skipped by design', async () => {
    const w = world('required', () => [node('build', 'SKIPPED'), node('Release', 'SKIPPED')]);
    const refusal = await awaitGreenChecks(
      w.ctx,
      1,
      () => {},
      { sha: 'landing', required: ['build'], names: ['build', 'Release'] },
      w.io,
    );
    expect(refusal).toContain('no check has reached a verdict under: build (skipped)');
    expect(refusal).not.toContain('Release');
  });

  it('lets a check nobody expects rest on skipped, but not on cancelled', async () => {
    const skipped = world('required', () => [GREEN, node('optional-lint', 'SKIPPED')]);
    expect(await awaitGreenChecks(skipped.ctx, 1, () => {}, EXPECT, skipped.io)).toBeNull();
    const cancelled = world('required', () => [GREEN, node('optional-lint', 'CANCELLED')]);
    expect(await awaitGreenChecks(cancelled.ctx, 1, () => {}, EXPECT, cancelled.io)).toContain(
      'optional-lint (cancelled)',
    );
  });

  it('still refuses at once on a check that failed, whatever else its name carries', async () => {
    const w = world('required', () => [node('build', 'SUCCESS'), node('build', 'FAILURE')]);
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'checks failed: build (FAILURE)',
    );
    expect(w.waited()).toBe(0);
  });

  describe("under a person's --land, where a check stands on its best completed run", () => {
    const BEST = { ...EXPECT, bestRun: true };

    it('lands on a check an earlier run passed, though a newer run of it on the same head failed', async () => {
      // The live case: the second run on an unchanged head lost its runner.
      const w = world('required', () => [node('build', 'SUCCESS'), node('build', 'FAILURE')]);
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toBeNull();
      expect(w.waited()).toBe(0);
    });

    it('does not wait on a newer run still going under a name a run already passed', async () => {
      const w = world('required', () => [node('build', 'SUCCESS'), node('build', '')]);
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toBeNull();
      expect(w.waited()).toBe(0);
    });

    it('still refuses at once on a check no run passed', async () => {
      const w = world('required', () => [
        GREEN,
        node('lint', 'FAILURE'),
        node('lint', 'CANCELLED'),
      ]);
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toContain(
        'checks failed: lint (FAILURE)',
      );
      expect(w.waited()).toBe(0);
    });

    it('still waits on a check whose only run is unfinished', async () => {
      const w = world('required', (clock) => [node('build', clock < 60_000 ? '' : 'SUCCESS')]);
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toBeNull();
      expect(w.waited()).toBeGreaterThanOrEqual(60_000);
    });

    it('still waits on a suite GitHub has open on the head, whatever its checks already passed', async () => {
      const w = world('required', () => [node('build', 'SUCCESS'), node('build', '')], {
        openSuites: (clock) => (clock < 60_000 ? [suite('github-actions', 1)] : []),
      });
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toBeNull();
      expect(w.waited()).toBeGreaterThanOrEqual(60_000);
    });

    it('waits that suite out, then lands on the earlier pass when the newer run ends in failure', async () => {
      const w = world(
        'required',
        (clock) => [node('build', 'SUCCESS'), node('build', clock < 60_000 ? '' : 'FAILURE')],
        { openSuites: (clock) => (clock < 60_000 ? [suite('github-actions', 1)] : []) },
      );
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toBeNull();
      expect(w.waited()).toBeGreaterThanOrEqual(60_000);
    });

    it('refuses on a check that first registers in that suite and fails, with no run of it passed', async () => {
      const w = world(
        'required',
        (clock) => [
          node('build', 'SUCCESS'),
          node('build', ''),
          ...(clock < 60_000 ? [] : [node('lint', 'FAILURE')]),
        ],
        { openSuites: () => [suite('github-actions', 2)] },
      );
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toContain(
        'checks failed: lint (FAILURE)',
      );
    });

    it('does not call a rerun stuck that sits queued under a name a run already passed', async () => {
      // The suite stays open past the stuck threshold, so the wait outlasts it either way.
      const rerunQueued = () =>
        world('required', () => [node('build', 'SUCCESS'), run('build', 'QUEUED', 2)], {
          timeoutMinutes: 120,
          stuckMinutes: 5,
          openSuites: (clock) => (clock < 10 * 60_000 ? [suite('github-actions', 1)] : []),
        });
      const w = rerunQueued();
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, BEST, w.io)).toBeNull();
      expect(w.waited()).toBeGreaterThanOrEqual(10 * 60_000);
      // Any other landing judges every run: the same rerun is stuck at the threshold.
      const other = rerunQueued();
      expect(await awaitGreenChecks(other.ctx, 1, () => {}, EXPECT, other.io)).toStartWith(
        'check(s) stuck in queued, never started while this landing watched: build (5 minutes); ',
      );
      expect(other.waited()).toBe(5 * 60_000);
    });
  });

  describe('the first look of a standing approval, which has no time to wait and reads no suite', () => {
    const FIRST = { ...EXPECT, bestRun: true, skipSuites: true };
    /** The world with a zero checks timeout, counting the reads of the head's check suites. */
    const look = (checks: Check[], open: Suite[] = [suite('github-actions', 1)]) => {
      const w = world('required', () => checks, { timeoutMinutes: 0, openSuites: () => open });
      const read = w.io.read;
      let suiteReads = 0;
      w.io.read = (argv) => {
        if (argv[1] === 'api') suiteReads += 1;
        return read(argv);
      };
      return { ...w, suiteReads: () => suiteReads };
    };

    it('answers green on a check a run passed while a newer run of it is in a suite still open', async () => {
      const w = look([node('build', 'SUCCESS'), node('build', '')]);
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, FIRST, w.io)).toBeNull();
      expect(w.waited()).toBe(0);
      expect(w.suiteReads()).toBe(0);
    });

    it('is what makes the difference: the same look that reads the suites refuses on the open one', async () => {
      const w = look([node('build', 'SUCCESS'), node('build', '')]);
      expect(
        await awaitGreenChecks(w.ctx, 1, () => {}, { ...FIRST, skipSuites: false }, w.io),
      ).toContain('check suite(s) on the landing head have not finished: github-actions');
    });

    it('still refuses at once on a check no run passed, failed or unfinished, and on an expected check not there', async () => {
      for (const [checks, why] of [
        [[GREEN, node('lint', 'FAILURE')], 'checks failed: lint (FAILURE)'],
        [[GREEN, node('lint', '')], 'checks still unfinished: lint, after 0 minutes'],
        [[node('build', 'SKIPPED')], 'no check has reached a verdict under: build'],
        [[node('lint', 'SUCCESS')], 'expected check(s) have not registered on the landing head'],
      ] satisfies Array<[Check[], string]>) {
        const w = look(checks);
        expect(await awaitGreenChecks(w.ctx, 1, () => {}, FIRST, w.io)).toContain(why);
        expect(w.waited()).toBe(0);
      }
    });
  });

  it('names a check that stays queued, with how long, instead of waiting out the checks timeout', async () => {
    const w = world('required', () => [GREEN, run('deploy-preview', 'QUEUED')], {
      timeoutMinutes: 120,
    });
    const said: string[] = [];
    const refusal = await awaitGreenChecks(w.ctx, 1, (line) => said.push(line), EXPECT, w.io);
    expect(refusal).toStartWith(
      'check(s) stuck in queued, never started while this landing watched: deploy-preview (30 minutes); ',
    );
    expect(refusal).toContain('stuckCheckMinutes (30)');
    expect(w.waited()).toBe(30 * 60_000);
    // Until then it is unfinished work like any other, and the wait says so.
    expect(said[0]).toBe('checks still unfinished: deploy-preview; waiting');
  });

  it('takes how long queued is stuck from stuckCheckMinutes', async () => {
    const w = world('required', () => [GREEN, run('deploy-preview', 'QUEUED')], {
      timeoutMinutes: 120,
      stuckMinutes: 5,
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'deploy-preview (5 minutes); a check queued for stuckCheckMinutes (5)',
    );
    expect(w.waited()).toBe(5 * 60_000);
  });

  it('reports how long in seconds when a check is stuck inside a minute', async () => {
    const w = world('required', () => [GREEN, run('deploy-preview', 'QUEUED')], {
      timeoutMinutes: 120,
      stuckMinutes: 0.5,
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toStartWith(
      'check(s) stuck in queued, never started while this landing watched: deploy-preview (30 seconds); a check queued for stuckCheckMinutes (0.5)',
    );
    expect(w.waited()).toBe(30_000);
  });

  it('names every stuck check, and not one that is running beside them', async () => {
    const w = world(
      'required',
      () => [
        run('build', 'IN_PROGRESS', 1),
        run('deploy-preview', 'QUEUED', 2),
        run('scan', 'QUEUED', 3),
      ],
      { timeoutMinutes: 120, stuckMinutes: 5 },
    );
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toStartWith(
      'check(s) stuck in queued, never started while this landing watched: deploy-preview (5 minutes), scan (5 minutes); ',
    );
  });

  it('does not call a check stuck that its provider started, or one held for a person or a concurrency rule', async () => {
    for (const held of [
      run('deploy-preview', 'IN_PROGRESS'),
      run('deploy-preview', 'WAITING'),
      run('deploy-preview', 'PENDING'),
      // A commit status: its PENDING cannot tell a queued job from a running one.
      { context: 'deploy-preview', state: 'PENDING' } as unknown as Check,
    ]) {
      const w = world('required', () => [GREEN, held], { timeoutMinutes: 20, stuckMinutes: 5 });
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBe(
        'checks still unfinished: deploy-preview, after 20 minutes',
      );
      expect(w.waited()).toBe(20 * 60_000);
    }
  });

  it('lands when a queued check starts and passes inside the threshold', async () => {
    const w = world(
      'required',
      (clock) => [
        GREEN,
        clock < 4 * 60_000
          ? run('deploy-preview', 'QUEUED')
          : clock < 9 * 60_000
            ? run('deploy-preview', 'IN_PROGRESS')
            : { ...run('deploy-preview', 'COMPLETED'), conclusion: 'SUCCESS' },
      ],
      { timeoutMinutes: 120, stuckMinutes: 5 },
    );
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBe(9 * 60_000);
  });

  it('counts a rerun whose details link changed from when it was queued, not from the run it replaced', async () => {
    const w = world(
      'required',
      (clock) => [GREEN, run('deploy-preview', 'QUEUED', clock < 4 * 60_000 ? 1 : 2)],
      { timeoutMinutes: 120, stuckMinutes: 5 },
    );
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'deploy-preview (5 minutes)',
    );
    expect(w.waited()).toBe(9 * 60_000);
  });

  it('cannot tell a rerun that keeps its name, its details link or place, and its start time from the run it replaced', async () => {
    // What the rollup shows for such a rerun is the same node on every poll, so the replacement
    // inherits the first sighting: stuck at five minutes of the wait, not five from the rerun.
    for (const same of [
      run('deploy-preview', 'QUEUED'),
      { name: 'deploy-preview', status: 'QUEUED', conclusion: '' },
      { ...run('deploy-preview', 'QUEUED'), startedAt: CREATED },
      { name: 'deploy-preview', status: 'QUEUED', conclusion: '', startedAt: CREATED },
    ]) {
      const w = world('required', () => [GREEN, same], { timeoutMinutes: 120, stuckMinutes: 5 });
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
        'deploy-preview (5 minutes)',
      );
      expect(w.waited()).toBe(5 * 60_000);
    }
  });

  // A replacement at minute four, three ways: under the link of the run it replaced, with no link
  // in that run's place, and under a link of its own. Each carries its own start time.
  const replacements: Array<[string, (clock: number) => Check]> = [
    ['a reused link', () => run('deploy-preview', 'QUEUED')],
    ['no link', () => ({ name: 'deploy-preview', status: 'QUEUED', conclusion: '' })],
    ['a new link', (clock) => run('deploy-preview', 'QUEUED', clock < 4 * 60_000 ? 1 : 2)],
  ];
  const replacedAtFour = (queued: (clock: number) => Check, clock: number): Check => ({
    ...queued(clock),
    startedAt: clock < 4 * 60_000 ? CREATED : REPLACED,
  });

  it('does not refuse a replacement at minute four that passes at minute six, whatever link it carries', async () => {
    for (const [, queued] of replacements) {
      const w = world(
        'required',
        (clock) => [
          GREEN,
          clock < 6 * 60_000
            ? replacedAtFour(queued, clock)
            : { ...replacedAtFour(queued, clock), status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
        { timeoutMinutes: 120, stuckMinutes: 5 },
      );
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
      expect(w.waited()).toBe(6 * 60_000);
    }
  });

  it('counts a replacement that changed only its start time from when it replaced the run before it', async () => {
    for (const [, queued] of replacements) {
      const w = world('required', (clock) => [GREEN, replacedAtFour(queued, clock)], {
        timeoutMinutes: 120,
        stuckMinutes: 5,
      });
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
        'deploy-preview (5 minutes)',
      );
      expect(w.waited()).toBe(9 * 60_000);
    }
  });

  it('does not hand a run the time of a namesake that left the list, when only its place says which it is', async () => {
    // Two queued runs of one name with no link: the second is listed from minute three, and the
    // first leaves at minute four, so the second moves into its place. No start time, and the one
    // `gh` prints for a run that has none: neither tells the two apart.
    for (const startedAt of [undefined, '0001-01-01T00:00:00Z']) {
      const linkless = { name: 'deploy-preview', status: 'QUEUED', conclusion: '', startedAt };
      const w = world(
        'required',
        (clock) => [
          GREEN,
          ...(clock < 4 * 60_000 ? [linkless] : []),
          ...(clock >= 3 * 60_000 ? [linkless] : []),
        ],
        { timeoutMinutes: 120, stuckMinutes: 5 },
      );
      expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
        'deploy-preview (5 minutes)',
      );
      expect(w.waited()).toBe(9 * 60_000);
    }
  });

  it('does not refuse the run left when a namesake leaves the list, if it passes two minutes on', async () => {
    const linkless = { name: 'deploy-preview', status: 'QUEUED', conclusion: '' };
    const w = world(
      'required',
      (clock) => [
        GREEN,
        ...(clock < 4 * 60_000 ? [linkless] : []),
        ...(clock < 3 * 60_000
          ? []
          : [clock < 6 * 60_000 ? linkless : { name: 'deploy-preview', conclusion: 'SUCCESS' }]),
      ],
      { timeoutMinutes: 120, stuckMinutes: 5 },
    );
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBe(6 * 60_000);
  });

  it('keeps the count of a run its start time identifies when a namesake leaves the list', async () => {
    const w = world(
      'required',
      (clock) => [
        GREEN,
        { ...run('deploy-preview', 'QUEUED', 1), startedAt: CREATED },
        ...(clock < 4 * 60_000
          ? [{ ...run('deploy-preview', 'QUEUED', 2), startedAt: REPLACED }]
          : []),
      ],
      { timeoutMinutes: 120, stuckMinutes: 5 },
    );
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toContain(
      'deploy-preview (5 minutes)',
    );
    expect(w.waited()).toBe(5 * 60_000);
  });

  it('still refuses at once on a failed check beside a queued one', async () => {
    const w = world('required', () => [node('build', 'FAILURE'), run('deploy-preview', 'QUEUED')], {
      stuckMinutes: 5,
    });
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBe(
      'checks failed: build (FAILURE)',
    );
    expect(w.waited()).toBe(0);
  });

  it('lands a complete green list at once', async () => {
    const w = world('required', () => [GREEN]);
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
    expect(w.waited()).toBe(0);
  });

  it('lands at once where the config says the repository runs no checks', async () => {
    const w = world('none', () => []);
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, { sha: 'landing' }, w.io)).toBeNull();
    expect(w.waited()).toBe(0);
  });

  it('never waits past the configured timeout, to the millisecond', async () => {
    const w = world('required', () => [], { timeoutMinutes: 0.501 });
    await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io);
    expect(w.waited()).toBe(30_060);
  });

  it('waits for the pull request to show the landing head', async () => {
    const w = world('required', () => [GREEN]);
    expect(
      await awaitGreenChecks(w.ctx, 1, () => {}, { sha: 'another', required: ['build'] }, w.io),
    ).toContain('does not show the landing head');
  });

  /** The world's tracker, unreachable for the pull request read while `down` says so, as `sh` reports it. */
  const outage = (w: ReturnType<typeof world>, down: (clock: number) => boolean) => {
    const read = w.io.read;
    const polls = { failed: 0 };
    w.io.read = (argv) => {
      if (argv[1] !== 'pr' || !down(w.waited())) return read(argv);
      polls.failed += 1;
      throw new TransportFailure(
        `${argv.join(' ')}\nerror connecting to api.github.com\ncheck your internet connection or https://githubstatus.com`,
      );
    };
    return polls;
  };

  it('reads again after a poll the tracker could not answer, and lands once the checks are green', async () => {
    const w = world('required', (clock) =>
      clock >= 180_000 ? [GREEN] : [{ name: 'build', conclusion: '' }],
    );
    // Unreachable for under a minute, mid-wait, while the build is still running.
    const polls = outage(w, (clock) => clock >= 60_000 && clock < 110_000);
    const said: string[] = [];
    expect(await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).toBeNull();
    expect(polls.failed).toBeGreaterThan(1);
    expect(said.filter((m) => m.includes('could not be reached'))).toHaveLength(polls.failed);
    expect(said).toContain(
      'the tracker could not be reached (error connecting to api.github.com); reading again in 5s',
    );
  });

  it('backs off between reads of an unreachable tracker: five seconds, doubling to a minute', async () => {
    const w = world('required', () => [GREEN]);
    outage(w, (clock) => clock < 240_000);
    const at: number[] = [];
    const read = w.io.read;
    w.io.read = (argv) => {
      if (argv[1] === 'pr') at.push(w.waited());
      return read(argv);
    };
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
    expect(at).toEqual([0, 5_000, 15_000, 35_000, 75_000, 135_000, 195_000, 255_000]);
  });

  it('throws a transport failure, never a refusal, when the tracker stays unreachable past the window', async () => {
    const w = world('required', () => [GREEN], { timeoutMinutes: 45 });
    outage(w, () => true);
    await expect(awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).rejects.toBeInstanceOf(
      TransportFailure,
    );
    expect(w.waited()).toBe(TRANSPORT_WINDOW_MS);
  });

  it('counts the window from the first failed read of each outage, not across outages', async () => {
    const w = world('required', (clock) =>
      clock >= 9 * 60_000 ? [GREEN] : [{ name: 'build', conclusion: '' }],
    );
    // Two outages of four minutes each, a reachable minute between them: eight minutes unreachable in all.
    outage(w, (clock) => clock < 240_000 || (clock >= 300_000 && clock < 540_000));
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBeNull();
  });

  it('stops asking an unreachable tracker at the checks deadline, still with a transport failure', async () => {
    const w = world('required', () => [GREEN], { timeoutMinutes: 2 });
    outage(w, () => true);
    await expect(awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).rejects.toBeInstanceOf(
      TransportFailure,
    );
    expect(w.waited()).toBe(120_000);
  });

  it('throws any other failed read at once, without waiting', async () => {
    const w = world('required', () => [GREEN]);
    w.io.read = () => {
      throw new Error('gh pr view 1\nno pull requests found');
    };
    await expect(awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).rejects.toThrow(
      'no pull requests found',
    );
    expect(w.waited()).toBe(0);
  });

  it('stops waiting on an unreachable tracker within a second of a stop', async () => {
    const w = world('required', () => [GREEN]);
    outage(w, () => true);
    const sleep = w.io.sleep;
    w.io.sleep = async (ms) => {
      await sleep(ms);
      if (w.waited() >= 20_000) beginStop();
    };
    await expect(awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).rejects.toThrow(RunStopping);
    expect(w.waited()).toBeLessThanOrEqual(21_000);
  });

  /** The same, for the check-suites read alone: the checks are green and readable throughout. */
  const suitesOutage = (w: ReturnType<typeof world>, down: (clock: number) => boolean) => {
    const read = w.io.read;
    const seen = { at: [] as number[], asked: [] as string[][] };
    w.io.read = (argv) => {
      seen.asked.push(argv);
      if (argv[1] !== 'api') return read(argv);
      seen.at.push(w.waited());
      if (!down(w.waited())) return read(argv);
      throw new TransportFailure(`${argv.join(' ')}\ngh: Server Error (HTTP 502)`);
    };
    return seen;
  };

  it('reads the check suites again after a server error, with the same backoff, and lands once they answer', async () => {
    const w = world('required', () => [GREEN]);
    const seen = suitesOutage(w, (clock) => clock < 50_000);
    const said: string[] = [];
    expect(await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).toBeNull();
    expect(seen.at).toEqual([0, 5_000, 15_000, 35_000, 75_000]);
    expect(said).toEqual(
      [5, 10, 20, 40].map(
        (seconds) =>
          `the tracker could not be reached (gh: Server Error (HTTP 502)); reading again in ${seconds}s`,
      ),
    );
  });

  it('throws a transport failure, never a refusal, when the check suites stay unreachable past the window', async () => {
    const w = world('required', () => [GREEN], { timeoutMinutes: 45 });
    const seen = suitesOutage(w, () => true);
    const said: string[] = [];
    await expect(
      awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io),
    ).rejects.toBeInstanceOf(TransportFailure);
    expect(w.waited()).toBe(TRANSPORT_WINDOW_MS);
    expect(said.filter((m) => m.includes('cannot be read'))).toEqual([]);
    // Nothing but the gate's two reads was sent to the tracker.
    expect([...new Set(seen.asked.map((argv) => argv.slice(0, 3).join(' ')))]).toEqual([
      'gh pr view',
      'gh api --paginate',
    ]);
  });

  it('stops asking for unreachable check suites at the checks deadline, still with a transport failure', async () => {
    const w = world('required', () => [GREEN], { timeoutMinutes: 2 });
    suitesOutage(w, () => true);
    await expect(awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).rejects.toBeInstanceOf(
      TransportFailure,
    );
    expect(w.waited()).toBe(120_000);
  });

  it('still waits on check suites the tracker refused to show, and refuses at the timeout', async () => {
    const w = world('required', () => [GREEN]);
    const read = w.io.read;
    const at: number[] = [];
    w.io.read = (argv) => {
      if (argv[1] !== 'api') return read(argv);
      at.push(w.waited());
      throw new Error(`${argv.join(' ')}\ngh: Resource not accessible by integration (HTTP 403)`);
    };
    expect(await awaitGreenChecks(w.ctx, 1, () => {}, EXPECT, w.io)).toBe(
      'the check suites of the landing head cannot be read, after 10 minutes',
    );
    expect(at.slice(0, 3)).toEqual([0, 15_000, 30_000]);
  });

  const HTML_503 =
    '<html><head><title>503 Service Unavailable</title></head><body><center><h1>503 Service Unavailable</h1></center></body></html>';
  /**
   * The check-suites read made by the real `sh`, over a `gh` that answers a gateway's HTML error
   * page as gh 2.108.0 was seen to: `gh: HTTP 503` when the pages are read whole, and under `--jq`
   * a parse error with no status in it. The checks are green and readable throughout.
   */
  const gatewayOutage = (w: ReturnType<typeof world>, down: (clock: number) => boolean) => {
    const answer = w.io.read;
    const seen = { at: [] as number[], ran: [] as string[][] };
    spawn = spyOn(Bun, 'spawnSync').mockImplementation(((argv: string[]) => {
      seen.ran.push(argv);
      seen.at.push(w.waited());
      if (!down(w.waited()))
        return { exitCode: 0, stdout: Buffer.from(answer(argv)), stderr: Buffer.from('') };
      return {
        exitCode: 1,
        stdout: Buffer.from(`[${HTML_503}]`),
        stderr: Buffer.from(
          argv.includes('--jq')
            ? "invalid character '<' looking for beginning of value\n"
            : 'gh: HTTP 503\n',
        ),
      };
    }) as unknown as typeof Bun.spawnSync);
    w.io.read = (argv) => (argv[1] === 'api' ? sh(w.ctx, argv) : answer(argv));
    return seen;
  };
  const SUITES_READ = [
    'gh',
    'api',
    '--paginate',
    '--slurp',
    'repos/o/r/commits/landing/check-suites?per_page=100',
  ];

  it('reads the check suites again after a gateway answers with an HTML error page, and lands once they answer', async () => {
    const w = world('required', () => [GREEN]);
    const seen = gatewayOutage(w, (clock) => clock < 50_000);
    const said: string[] = [];
    expect(await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).toBeNull();
    expect(seen.at).toEqual([0, 5_000, 15_000, 35_000, 75_000]);
    expect(said).toEqual(
      [5, 10, 20, 40].map(
        (seconds) =>
          `the tracker could not be reached (gh: HTTP 503); reading again in ${seconds}s`,
      ),
    );
  });

  it('throws a transport failure, never a refusal, when a gateway answers the check suites with an HTML error page past the window', async () => {
    const w = world('required', () => [GREEN], { timeoutMinutes: 45 });
    const seen = gatewayOutage(w, () => true);
    const said: string[] = [];
    const thrown = await awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io).catch(
      (error) => error,
    );
    expect(thrown).toBeInstanceOf(TransportFailure);
    expect(thrown.message).toBe(`${SUITES_READ.join(' ')}\ngh: HTTP 503`);
    expect(w.waited()).toBe(TRANSPORT_WINDOW_MS);
    expect(said.filter((m) => m.includes('cannot be read'))).toEqual([]);
    // No command was run but that read: nothing was written to the tracker.
    expect(seen.ran.length).toBeGreaterThan(1);
    expect(seen.ran.filter((argv) => argv.join(' ') !== SUITES_READ.join(' '))).toEqual([]);
  });

  it('ends a gateway outage on the check suites at a checks deadline inside the window, still with a transport failure', async () => {
    const w = world('required', () => [GREEN], { timeoutMinutes: 0.5 });
    gatewayOutage(w, () => true);
    const said: string[] = [];
    await expect(
      awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io),
    ).rejects.toBeInstanceOf(TransportFailure);
    expect(w.waited()).toBe(30_000);
    expect(said.filter((m) => m.includes('cannot be read'))).toEqual([]);
  });

  it('a stop during the wait on unreachable check suites ends it as a stop, not as suites that cannot be read', async () => {
    const w = world('required', () => [GREEN]);
    suitesOutage(w, () => true);
    const sleep = w.io.sleep;
    w.io.sleep = async (ms) => {
      await sleep(ms);
      if (w.waited() >= 20_000) beginStop();
    };
    const said: string[] = [];
    await expect(awaitGreenChecks(w.ctx, 1, (m) => said.push(m), EXPECT, w.io)).rejects.toThrow(
      RunStopping,
    );
    expect(w.waited()).toBeLessThanOrEqual(21_000);
    expect(said.filter((m) => m.includes('cannot be read'))).toEqual([]);
  });
});

describe('the checks a landing expects from the reviewed head', () => {
  // The reviewed head of a real landing: a run made while the pull request was a draft skipped every
  // job, its matrix name unexpanded; the run made once it was ready passed. The landing head, after a
  // catch-up, only ever gets the second kind.
  const reviewed = [
    { name: 'Install, Codegen', verdict: 'skipped' },
    { name: 'Install, Codegen', verdict: 'success' },
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, as GitHub names an unexpanded matrix job.
    { name: 'Tests (${{ matrix.shard }}/3)', verdict: 'skipped' },
    { name: 'Tests (1/3)', verdict: 'success' },
    { name: 'Tests (2/3)', verdict: 'success' },
    { name: 'Tests (3/3)', verdict: 'success' },
    { name: 'Story Tests', verdict: 'skipped' },
    { name: 'Story Tests', verdict: 'skipped' },
  ];

  it('does not expect a name that was only ever skipped, such as the unexpanded matrix job of a draft run', () => {
    const { names } = reviewedChecks(reviewed);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the same unexpanded GitHub Actions job name.
    expect(names).not.toContain('Tests (${{ matrix.shard }}/3)');
    expect(names).not.toContain('Story Tests');
  });

  it('expects every name that ran, even when the draft run skipped it too', () => {
    const { names, passed } = reviewedChecks(reviewed);
    expect(names.sort()).toEqual(['Install, Codegen', 'Tests (1/3)', 'Tests (2/3)', 'Tests (3/3)']);
    expect(passed.sort()).toEqual(names.sort());
  });

  it('still expects a check that ran and failed at review', () => {
    expect(reviewedChecks([{ name: 'Lint', verdict: 'failure' }]).names).toEqual(['Lint']);
  });
});
