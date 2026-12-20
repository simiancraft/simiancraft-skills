import { describe, expect, it } from 'bun:test';
import type { DeploySignal } from './config.ts';
import {
  checkRun,
  MERGE_SHA,
  OTHER_SHA,
  standInReads,
  workflowRun,
} from './deploy-signal.fixture.ts';
import { type DeployReads, ghDeployReads, readDeployEvidence } from './deploy-signal.ts';

const WORKFLOW: DeploySignal = { workflow: 'deploy.yml' };
const CHECK: DeploySignal = { check: 'Deploy to staging' };
const query = (signal: DeploySignal, sha = MERGE_SHA) => ({
  signal,
  repo: 'o/floor',
  baseBranch: 'main',
  sha,
});
const SHORT = MERGE_SHA.slice(0, 12);

/** The state a workflow signal reads from these runs. */
const fromRuns = (...workflowRuns: unknown[]) =>
  readDeployEvidence(query(WORKFLOW), standInReads({ workflowRuns }).reads).state;
/** The state a check signal reads from these check runs. */
const fromChecks = (...checkRuns: unknown[]) =>
  readDeployEvidence(query(CHECK), standInReads({ checkRuns }).reads).state;

describe('a workflow deploy signal', () => {
  it('asks for that workflow on the base branch at the merge commit, and reads a success', () => {
    const { reads, requests } = standInReads({ workflowRuns: [workflowRun()] });
    expect(readDeployEvidence(query(WORKFLOW), reads)).toEqual({
      state: 'success',
      reason: `run 1001 (attempt 1) of workflow deploy.yml for ${SHORT} succeeded`,
    });
    expect(requests).toEqual([
      {
        read: 'workflowRuns',
        repo: 'o/floor',
        workflow: 'deploy.yml',
        branch: 'main',
        sha: MERGE_SHA,
        page: 1,
        perPage: 100,
      },
    ]);
  });

  it('reads missing when no run exists, as when the forge refused to start one', () => {
    expect(readDeployEvidence(query(WORKFLOW), standInReads().reads)).toEqual({
      state: 'missing',
      reason: `GitHub lists no workflow deploy.yml on main for ${SHORT}`,
    });
  });

  it('reads pending for a run that has not completed, whatever it is waiting on', () => {
    for (const status of ['queued', 'in_progress', 'waiting', 'requested', 'pending', 'novel']) {
      expect(
        readDeployEvidence(
          query(WORKFLOW),
          standInReads({ workflowRuns: [workflowRun({ status, conclusion: null })] }).reads,
        ),
      ).toEqual({
        state: 'pending',
        reason: `run 1001 (attempt 1) of workflow deploy.yml for ${SHORT} is ${status}`,
      });
    }
  });

  it('reads unsuccessful for every completed conclusion but success', () => {
    for (const conclusion of [
      'failure',
      'cancelled',
      'startup_failure',
      'timed_out',
      'action_required',
      'skipped',
      'neutral',
      'stale',
      'novel',
    ]) {
      expect(
        readDeployEvidence(
          query(WORKFLOW),
          standInReads({ workflowRuns: [workflowRun({ conclusion })] }).reads,
        ),
      ).toEqual({
        state: 'unsuccessful',
        reason: `run 1001 (attempt 1) of workflow deploy.yml for ${SHORT} completed with conclusion ${conclusion}`,
      });
    }
    expect(fromRuns(workflowRun({ conclusion: null }))).toBe('unsuccessful');
  });

  it('does not take a success on another commit, branch, or workflow', () => {
    expect(fromRuns(workflowRun({ head_sha: OTHER_SHA }))).toBe('missing');
    expect(fromRuns(workflowRun({ head_branch: 'release' }))).toBe('missing');
    expect(fromRuns(workflowRun({ head_branch: null }))).toBe('missing');
    expect(fromRuns(workflowRun({ path: '.github/workflows/ci.yml' }))).toBe('missing');
    expect(fromRuns(workflowRun({ path: '.github/workflows/deploy.yml.bak' }))).toBe('missing');
  });

  it('judges the merge by its own run among unrelated ones', () => {
    expect(
      fromRuns(
        workflowRun({ id: 1, head_sha: OTHER_SHA, run_started_at: '2026-12-01T12:00:00Z' }),
        workflowRun({ id: 2, conclusion: 'failure' }),
        workflowRun({ id: 3, head_branch: 'release', run_started_at: '2026-12-01T12:00:00Z' }),
      ),
    ).toBe('unsuccessful');
  });

  it('lets the newest run decide, in whatever order the forge lists them', () => {
    const success = workflowRun({ id: 1, run_started_at: '2026-12-01T10:00:00Z' });
    const laterQueued = workflowRun({
      id: 2,
      status: 'queued',
      conclusion: null,
      run_started_at: '2026-12-01T11:00:00Z',
    });
    const laterFailure = workflowRun({
      id: 2,
      conclusion: 'failure',
      run_started_at: '2026-12-01T11:00:00Z',
    });
    expect(fromRuns(success, laterQueued)).toBe('pending');
    expect(fromRuns(laterQueued, success)).toBe('pending');
    expect(fromRuns(success, laterFailure)).toBe('unsuccessful');
    expect(fromRuns(laterFailure, success)).toBe('unsuccessful');
    const failure = workflowRun({ id: 1, conclusion: 'failure' });
    const laterSuccess = workflowRun({ id: 2, run_started_at: '2026-12-01T11:00:00Z' });
    expect(fromRuns(failure, laterSuccess)).toBe('success');
    expect(fromRuns(laterSuccess, failure)).toBe('success');
  });

  it('counts a rerun of an older run as newer than a run that started before the rerun', () => {
    const newerRun = workflowRun({ id: 2, run_started_at: '2026-12-01T11:00:00Z' });
    const rerunOfOlder = workflowRun({
      id: 1,
      run_attempt: 2,
      status: 'in_progress',
      conclusion: null,
      created_at: '2026-12-01T10:00:00Z',
      run_started_at: '2026-12-01T12:00:00Z',
    });
    expect(
      readDeployEvidence(
        query(WORKFLOW),
        standInReads({ workflowRuns: [newerRun, rerunOfOlder] }).reads,
      ),
    ).toEqual({
      state: 'pending',
      reason: `run 1 (attempt 2) of workflow deploy.yml for ${SHORT} is in_progress`,
    });
  });

  it('breaks a tie in start time by attempt, then by run id', () => {
    const first = workflowRun({ id: 1, run_attempt: 1 });
    expect(fromRuns(first, workflowRun({ id: 1, run_attempt: 2, conclusion: 'failure' }))).toBe(
      'unsuccessful',
    );
    expect(fromRuns(workflowRun({ id: 2, conclusion: 'cancelled' }), first)).toBe('unsuccessful');
  });

  it('orders by the creation time when a run carries no start time', () => {
    expect(
      fromRuns(
        workflowRun({ id: 2, run_started_at: undefined, created_at: '2026-12-01T09:00:00Z' }),
        workflowRun({
          id: 1,
          conclusion: 'failure',
          run_started_at: undefined,
          created_at: '2026-12-01T09:30:00Z',
        }),
      ),
    ).toBe('unsuccessful');
  });
});

describe('a check deploy signal', () => {
  it('asks for that check on the merge commit, and reads a success', () => {
    const { reads, requests } = standInReads({ checkRuns: [checkRun()] });
    expect(readDeployEvidence(query(CHECK), reads)).toEqual({
      state: 'success',
      reason: `check run 2001 of 'Deploy to staging' for ${SHORT} succeeded`,
    });
    expect(requests).toEqual([
      {
        read: 'checkRuns',
        repo: 'o/floor',
        check: 'Deploy to staging',
        sha: MERGE_SHA,
        page: 1,
        perPage: 100,
      },
    ]);
  });

  it('reads missing, pending, and unsuccessful as a workflow signal does', () => {
    expect(readDeployEvidence(query(CHECK), standInReads().reads)).toEqual({
      state: 'missing',
      reason: `GitHub lists no check 'Deploy to staging' on ${SHORT}`,
    });
    expect(fromChecks(checkRun({ status: 'queued', conclusion: null }))).toBe('pending');
    expect(fromChecks(checkRun({ status: 'in_progress', conclusion: null }))).toBe('pending');
    for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped', 'neutral', null])
      expect(fromChecks(checkRun({ conclusion }))).toBe('unsuccessful');
    expect(
      readDeployEvidence(
        query(CHECK),
        standInReads({ checkRuns: [checkRun({ conclusion: 'cancelled' })] }).reads,
      ).reason,
    ).toBe(
      `check run 2001 of 'Deploy to staging' for ${SHORT} completed with conclusion cancelled`,
    );
  });

  it('does not take a success from another check or another commit', () => {
    expect(fromChecks(checkRun({ name: 'Deploy to production' }))).toBe('missing');
    expect(fromChecks(checkRun({ name: 'deploy to staging' }))).toBe('missing');
    expect(fromChecks(checkRun({ head_sha: OTHER_SHA }))).toBe('missing');
    expect(
      fromChecks(
        checkRun({ id: 9, name: 'Lint, Typecheck, Test' }),
        checkRun({ id: 5, conclusion: 'failure' }),
      ),
    ).toBe('unsuccessful');
  });

  it('lets the newest check run decide, so a rerun hides the success before it', () => {
    const success = checkRun({ id: 10 });
    const rerun = checkRun({ id: 11, status: 'in_progress', conclusion: null });
    expect(fromChecks(success, rerun)).toBe('pending');
    expect(fromChecks(rerun, success)).toBe('pending');
    expect(fromChecks(success, checkRun({ id: 11, conclusion: 'failure' }))).toBe('unsuccessful');
    expect(fromChecks(checkRun({ id: 10, conclusion: 'failure' }), checkRun({ id: 11 }))).toBe(
      'success',
    );
  });

  it('never reads the workflow list, and a workflow signal never reads the check list', () => {
    const checks = standInReads({ workflowRuns: [workflowRun()] });
    expect(readDeployEvidence(query(CHECK), checks.reads).state).toBe('missing');
    expect(checks.requests.map((r) => r.read)).toEqual(['checkRuns']);
    const runs = standInReads({ checkRuns: [checkRun()] });
    expect(readDeployEvidence(query(WORKFLOW), runs.reads).state).toBe('missing');
    expect(runs.requests.map((r) => r.read)).toEqual(['workflowRuns']);
  });
});

describe('a deploy signal whose results span pages', () => {
  it('reads every page before judging, so a later page can overturn an earlier one', () => {
    const olderSuccesses = [1, 2, 3, 4].map((id) =>
      workflowRun({ id, run_started_at: `2026-12-01T10:0${id}:00Z` }),
    );
    const newestFailure = workflowRun({
      id: 5,
      conclusion: 'failure',
      run_started_at: '2026-12-01T11:00:00Z',
    });
    const { reads, requests } = standInReads({
      workflowRuns: [...olderSuccesses, newestFailure],
      pageSize: 2,
    });
    expect(readDeployEvidence(query(WORKFLOW), reads).state).toBe('unsuccessful');
    expect(requests.map((r) => r.page)).toEqual([1, 2, 3]);
  });

  it('finds the one matching check run on the last page', () => {
    const others = Array.from({ length: 250 }, (_, i) => checkRun({ id: i + 1, name: `job ${i}` }));
    const { reads, requests } = standInReads({ checkRuns: [...others, checkRun({ id: 999 })] });
    expect(readDeployEvidence(query(CHECK), reads).state).toBe('success');
    expect(requests.map((r) => r.page)).toEqual([1, 2, 3]);
  });

  it('reads unreadable, never a verdict, from a list that stops short of its total', () => {
    const reads: DeployReads = {
      workflowRuns: ({ page }) => ({
        total_count: 3,
        workflow_runs: page === 1 ? [workflowRun({ id: 1 }), workflowRun({ id: 2 })] : [],
      }),
      checkRuns: () => ({ total_count: 0, check_runs: [] }),
    };
    expect(readDeployEvidence(query(WORKFLOW), reads)).toEqual({
      state: 'unreadable',
      reason: `could not read workflow deploy.yml on main for ${SHORT}: the workflow_runs list ended at 2 of 3 results`,
    });
  });

  it('reads unreadable from a list longer than it will page through', () => {
    const page = Array.from({ length: 100 }, (_, i) => checkRun({ id: i + 1 }));
    const pages: number[] = [];
    const reads: DeployReads = {
      workflowRuns: () => ({ total_count: 0, workflow_runs: [] }),
      checkRuns: (request) => {
        pages.push(request.page);
        return { total_count: 5000, check_runs: page };
      },
    };
    expect(readDeployEvidence(query(CHECK), reads)).toEqual({
      state: 'unreadable',
      reason: `could not read check 'Deploy to staging' on ${SHORT}: the check_runs list runs past 10 pages of 100`,
    });
    expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('reads unreadable from a total that is not a whole count of zero or more', () => {
    for (const total of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const reads: DeployReads = {
        workflowRuns: () => ({ total_count: total, workflow_runs: [workflowRun()] }),
        checkRuns: () => ({ total_count: total, check_runs: [checkRun()] }),
      };
      expect(readDeployEvidence(query(CHECK), reads)).toEqual({
        state: 'unreadable',
        reason: `could not read check 'Deploy to staging' on ${SHORT}: the check_runs list reported a total_count of ${total}, which is not a count`,
      });
      expect(readDeployEvidence(query(WORKFLOW), reads).state).toBe('unreadable');
    }
  });

  it('reads unreadable from a list that holds more results than its total', () => {
    const reads: DeployReads = {
      workflowRuns: () => ({
        total_count: 1,
        workflow_runs: [workflowRun({ id: 1 }), workflowRun({ id: 2 })],
      }),
      checkRuns: () => ({ total_count: 0, check_runs: [checkRun()] }),
    };
    expect(readDeployEvidence(query(CHECK), reads)).toEqual({
      state: 'unreadable',
      reason: `could not read check 'Deploy to staging' on ${SHORT}: the check_runs list held more results (1) than its total_count of 0`,
    });
    expect(readDeployEvidence(query(WORKFLOW), reads)).toEqual({
      state: 'unreadable',
      reason: `could not read workflow deploy.yml on main for ${SHORT}: the workflow_runs list held more results (2) than its total_count of 1`,
    });
  });

  it('reads unreadable when the total changes between pages, down or up', () => {
    const pages: number[] = [];
    const shrinking: DeployReads = {
      workflowRuns: () => ({ total_count: 0, workflow_runs: [] }),
      checkRuns: ({ page }) => {
        pages.push(page);
        return { total_count: page === 1 ? 3 : 2, check_runs: [checkRun({ id: page })] };
      },
    };
    expect(readDeployEvidence(query(CHECK), shrinking)).toEqual({
      state: 'unreadable',
      reason: `could not read check 'Deploy to staging' on ${SHORT}: the check_runs list changed its total_count from 3 to 2 between pages`,
    });
    expect(pages).toEqual([1, 2]);
    const growing: DeployReads = {
      workflowRuns: ({ page }) => ({
        total_count: page === 1 ? 2 : 3,
        workflow_runs: [workflowRun({ id: page })],
      }),
      checkRuns: () => ({ total_count: 0, check_runs: [] }),
    };
    expect(readDeployEvidence(query(WORKFLOW), growing)).toEqual({
      state: 'unreadable',
      reason: `could not read workflow deploy.yml on main for ${SHORT}: the workflow_runs list changed its total_count from 2 to 3 between pages`,
    });
  });
});

describe('deploy evidence that cannot be read', () => {
  it('reads unreadable, with the error, when a read throws', () => {
    expect(
      readDeployEvidence(query(WORKFLOW), standInReads({ fail: 'HTTP 502: Bad Gateway' }).reads),
    ).toEqual({
      state: 'unreadable',
      reason: `could not read workflow deploy.yml on main for ${SHORT}: HTTP 502: Bad Gateway`,
    });
    expect(
      readDeployEvidence(query(CHECK), standInReads({ fail: 'HTTP 403: rate limit' }).reads),
    ).toEqual({
      state: 'unreadable',
      reason: `could not read check 'Deploy to staging' on ${SHORT}: HTTP 403: rate limit`,
    });
  });

  it('reads unreadable, and does not throw, whatever a read throws', () => {
    const throwing = (thrown: unknown): DeployReads => {
      const read = () => {
        throw thrown;
      };
      return { workflowRuns: read, checkRuns: read };
    };
    expect(readDeployEvidence(query(CHECK), throwing('offline'))).toEqual({
      state: 'unreadable',
      reason: `could not read check 'Deploy to staging' on ${SHORT}: offline`,
    });
    expect(readDeployEvidence(query(WORKFLOW), throwing('offline'))).toEqual({
      state: 'unreadable',
      reason: `could not read workflow deploy.yml on main for ${SHORT}: offline`,
    });
    const uninspectable = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('no prototype for you');
        },
      },
    );
    for (const thrown of [
      null,
      undefined,
      7,
      '',
      {},
      { message: 'not an error' },
      Object.create(null),
      new Error(''),
      uninspectable,
    ]) {
      expect(readDeployEvidence(query(CHECK), throwing(thrown))).toEqual({
        state: 'unreadable',
        reason: `could not read check 'Deploy to staging' on ${SHORT}: the read threw something that carries no message`,
      });
      expect(readDeployEvidence(query(WORKFLOW), throwing(thrown)).state).toBe('unreadable');
    }
  });

  it('reads unreadable from a body that is not the list it asked for', () => {
    for (const body of [null, 'ok', [], {}, { workflow_runs: [] }, { total_count: 1 }]) {
      const reads: DeployReads = { workflowRuns: () => body, checkRuns: () => body };
      expect(readDeployEvidence(query(WORKFLOW), reads).state).toBe('unreadable');
      expect(readDeployEvidence(query(CHECK), reads).state).toBe('unreadable');
    }
  });

  it('reads unreadable when any result is not shaped like one, even beside a success', () => {
    for (const broken of [
      'a string',
      workflowRun({ id: '1001' }),
      workflowRun({ head_sha: undefined }),
      workflowRun({ status: undefined }),
      workflowRun({ conclusion: 0 }),
      workflowRun({ run_attempt: 'two' }),
      workflowRun({ path: undefined }),
      workflowRun({ run_started_at: 'yesterday' }),
      workflowRun({ run_started_at: undefined, created_at: undefined }),
      workflowRun({ run_started_at: 1_796_119_200_000 }),
      // A start time that cannot be made a string, as a JSON body can carry.
      workflowRun({ run_started_at: { toString: 1 } }),
    ]) {
      expect(fromRuns(workflowRun(), broken)).toBe('unreadable');
    }
    for (const broken of [
      null,
      checkRun({ id: undefined }),
      checkRun({ name: undefined }),
      checkRun({ head_sha: 7 }),
      checkRun({ status: undefined }),
      checkRun({ conclusion: true }),
    ]) {
      expect(fromChecks(checkRun(), broken)).toBe('unreadable');
    }
  });

  it('refuses a query it cannot ask exactly, without reading anything', () => {
    const { reads, requests } = standInReads({
      workflowRuns: [workflowRun()],
      checkRuns: [checkRun()],
    });
    const refused = [
      { ...query(WORKFLOW), sha: MERGE_SHA.slice(0, 12) },
      { ...query(CHECK), sha: '' },
      { ...query(WORKFLOW), repo: 'floor' },
      { ...query(CHECK), repo: 'o/floor/../other' },
      { ...query(WORKFLOW), baseBranch: '' },
      { ...query({ workflow: '.github/workflows/deploy.yml' }) },
      { ...query({ check: ' ' }) },
      { ...query({ workflow: 'deploy.yml', check: 'Deploy to staging' } as DeploySignal) },
      { ...query({} as DeploySignal) },
    ];
    for (const q of refused) expect(readDeployEvidence(q, reads).state).toBe('unreadable');
    expect(requests).toEqual([]);
    expect(readDeployEvidence({ ...query(WORKFLOW), sha: 'abc1234' }, reads).reason).toBe(
      "'abc1234' is not a full commit SHA",
    );
  });

  it('matches a commit whatever the case of its SHA', () => {
    const { reads, requests } = standInReads({ workflowRuns: [workflowRun()] });
    expect(readDeployEvidence(query(WORKFLOW, MERGE_SHA.toUpperCase()), reads).state).toBe(
      'success',
    );
    expect(requests[0].sha).toBe(MERGE_SHA);
    expect(fromRuns(workflowRun({ head_sha: MERGE_SHA.toUpperCase() }))).toBe('success');
  });
});

describe('the gh reads', () => {
  const recording = (stdout: string) => {
    const calls: string[][] = [];
    return {
      calls,
      gh: (args: string[]) => {
        calls.push(args);
        return stdout;
      },
    };
  };

  it("get a workflow's runs for the branch and commit", () => {
    const { calls, gh } = recording(
      JSON.stringify({ total_count: 1, workflow_runs: [workflowRun()] }),
    );
    expect(readDeployEvidence(query(WORKFLOW), ghDeployReads(gh)).state).toBe('success');
    expect(calls).toEqual([
      [
        'api',
        '-X',
        'GET',
        'repos/o/floor/actions/workflows/deploy.yml/runs',
        '-f',
        'branch=main',
        '-f',
        `head_sha=${MERGE_SHA}`,
        '-f',
        'per_page=100',
        '-f',
        'page=1',
      ],
    ]);
  });

  it('get every attempt of a named check on the commit', () => {
    const { calls, gh } = recording(JSON.stringify({ total_count: 1, check_runs: [checkRun()] }));
    expect(readDeployEvidence(query(CHECK), ghDeployReads(gh)).state).toBe('success');
    expect(calls).toEqual([
      [
        'api',
        '-X',
        'GET',
        `repos/o/floor/commits/${MERGE_SHA}/check-runs`,
        '-f',
        'check_name=Deploy to staging',
        '-f',
        'filter=all',
        '-f',
        'per_page=100',
        '-f',
        'page=1',
      ],
    ]);
  });

  it('read unreadable when gh fails or prints something that is not JSON', () => {
    const failing = ghDeployReads(() => {
      throw new Error('gh: Not Found (HTTP 404)');
    });
    expect(readDeployEvidence(query(WORKFLOW), failing)).toEqual({
      state: 'unreadable',
      reason: `could not read workflow deploy.yml on main for ${SHORT}: gh: Not Found (HTTP 404)`,
    });
    expect(
      readDeployEvidence(
        query(CHECK),
        ghDeployReads(() => '<html>'),
      ).state,
    ).toBe('unreadable');
  });
});
