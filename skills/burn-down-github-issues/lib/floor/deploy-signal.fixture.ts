/**
 * Deploy evidence as GitHub returns it, and a stand-in for the reads, for any test of code that
 * reads a deploy signal. The rows carry only the fields the reader uses.
 */

import type { DeployReads } from './deploy-signal.ts';

export const MERGE_SHA = '9e4cb344984dc127a511aad056b114c5aa39cb5c';
export const OTHER_SHA = '7b6e7350a1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6';

type Row = Record<string, unknown>;

/** A completed, successful run of `deploy.yml` on `main` at `MERGE_SHA`, unless overridden. */
export function workflowRun(overrides: Row = {}): Row {
  return {
    id: 1001,
    run_attempt: 1,
    head_branch: 'main',
    head_sha: MERGE_SHA,
    path: '.github/workflows/deploy.yml',
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-01T10:00:00Z',
    run_started_at: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

/** A completed, successful check run named `Deploy to staging` on `MERGE_SHA`, unless overridden. */
export function checkRun(overrides: Row = {}): Row {
  return {
    id: 2001,
    name: 'Deploy to staging',
    head_sha: MERGE_SHA,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

export type DeployRequest = {
  read: 'workflowRuns' | 'checkRuns';
  repo: string;
  sha: string;
  page: number;
  perPage: number;
  workflow?: string;
  branch?: string;
  check?: string;
};

/**
 * Reads that serve the given rows in pages of `pageSize` and record every request. They apply no
 * filter of their own, as a forge that ignored one would not, so what a reader returns shows what
 * it selected for itself. `fail` makes every read throw that message.
 */
export function standInReads(
  evidence: {
    workflowRuns?: unknown[];
    checkRuns?: unknown[];
    pageSize?: number;
    fail?: string;
  } = {},
): { reads: DeployReads; requests: DeployRequest[] } {
  const requests: DeployRequest[] = [];
  const size = evidence.pageSize ?? 100;
  const serve = (key: string, rows: unknown[], page: number) => {
    if (evidence.fail) throw new Error(evidence.fail);
    return { total_count: rows.length, [key]: rows.slice((page - 1) * size, page * size) };
  };
  return {
    requests,
    reads: {
      workflowRuns(request) {
        requests.push({ read: 'workflowRuns', ...request });
        return serve('workflow_runs', evidence.workflowRuns ?? [], request.page);
      },
      checkRuns(request) {
        requests.push({ read: 'checkRuns', ...request });
        return serve('check_runs', evidence.checkRuns ?? [], request.page);
      },
    },
  };
}
