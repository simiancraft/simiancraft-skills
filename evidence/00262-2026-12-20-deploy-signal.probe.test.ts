/**
 * Probes of readDeployEvidence beyond the committed tests. Save this file as
 * skills/burn-down-github-issues/lib/floor/deploy-signal.probe.test.ts in a checkout of the commit
 * under proof and run:  bun test skills/burn-down-github-issues/lib/floor/deploy-signal.probe.test.ts
 */
import { describe, expect, it } from 'bun:test';
import { type DeploySignal, resolveFloor } from './config.ts';
import { checkRun, MERGE_SHA, standInReads, workflowRun } from './deploy-signal.fixture.ts';
import { type DeployEvidenceState, readDeployEvidence } from './deploy-signal.ts';

const base = { repo: 'o/floor', baseBranch: 'main', sha: MERGE_SHA };
const fromRuns = (...workflowRuns: unknown[]) =>
  readDeployEvidence(
    { ...base, signal: { workflow: 'deploy.yml' } },
    standInReads({ workflowRuns }).reads,
  ).state;

describe('probe 01: two rows that started in the same second are ordered by attempt', () => {
  const first = workflowRun({ id: 1, run_attempt: 1 });
  const secondFailed = workflowRun({ id: 1, run_attempt: 2, conclusion: 'failure' });
  it('lets attempt 2 decide when it is listed after attempt 1', () => {
    expect(fromRuns(first, secondFailed)).toBe('unsuccessful');
  });
  it('lets attempt 2 decide when it is listed before attempt 1', () => {
    expect(fromRuns(secondFailed, first)).toBe('unsuccessful');
  });
  it('lets a successful attempt 2 decide over a failed attempt 1, in either order', () => {
    const firstFailed = workflowRun({ id: 1, run_attempt: 1, conclusion: 'failure' });
    const second = workflowRun({ id: 1, run_attempt: 2 });
    expect(fromRuns(firstFailed, second)).toBe('success');
    expect(fromRuns(second, firstFailed)).toBe('success');
  });
});

describe('probe 02: the selector a config resolves is the selector the reader takes', () => {
  const environment = { kind: 'web' as const, baseUrl: 'https://staging.example.com' };
  it('reads through a workflow selector and a check selector taken from a resolved floor block', () => {
    const cases: Array<[DeploySignal, Parameters<typeof standInReads>[0]]> = [
      [{ workflow: 'deploy.yml' }, { workflowRuns: [workflowRun()] }],
      [{ check: 'Deploy to staging' }, { checkRuns: [checkRun()] }],
    ];
    for (const [deploySignal, rows] of cases) {
      const { floor, faults } = resolveFloor({ environment: { ...environment, deploySignal } });
      expect(faults).toEqual([]);
      const signal = floor.environment.deploySignal;
      if (!signal) throw new Error('the resolved block lost its selector');
      expect(readDeployEvidence({ ...base, signal }, standInReads(rows).reads).state).toBe(
        'success',
      );
    }
  });
});

describe('probe 03: no evidence short of an explicit success reads success', () => {
  it('reads success from exactly one of every status and conclusion pairing', () => {
    const statuses = ['completed', 'queued', 'in_progress', 'waiting', 'requested', 'pending', ''];
    const conclusions = [
      'success',
      'failure',
      'cancelled',
      'skipped',
      'timed_out',
      'action_required',
      'neutral',
      'stale',
      'startup_failure',
      'SUCCESS',
      'success ',
      '',
      null,
    ];
    const successes: string[] = [];
    const states = new Set<DeployEvidenceState>();
    for (const status of statuses) {
      for (const conclusion of conclusions) {
        for (const state of [
          fromRuns(workflowRun({ status, conclusion })),
          readDeployEvidence(
            { ...base, signal: { check: 'Deploy to staging' } },
            standInReads({ checkRuns: [checkRun({ status, conclusion })] }).reads,
          ).state,
        ]) {
          states.add(state);
          if (state === 'success') successes.push(`${status}/${conclusion}`);
        }
      }
    }
    expect(successes).toEqual(['completed/success', 'completed/success']);
    expect([...states].sort()).toEqual(['pending', 'success', 'unsuccessful']);
  });
});
