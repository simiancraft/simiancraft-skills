import { describe, expect, it } from 'bun:test';
import { readActionsRefusal, refusalCause } from './actions-refusal.ts';

/** GitHub's annotation on a job it refused to start, as the parent issue quotes it. */
const BILLING =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";
const LOCKED = 'The job was not started because your account is locked due to a billing issue.';
/** GitHub's annotation on a job an Actions budget stopped, as read from live refused check runs. */
const BUDGET = 'The job was not started because an Actions budget is preventing further use.';
const ORDINARY = 'Process completed with exit code 1.';

/** Ordinary failures whose output quotes a whole refusal: a failed assertion, a logged fixture. */
const QUOTED = [
  `AssertionError: expected "${LOCKED}" to equal "ok"`,
  `AssertionError: expected "${BILLING}" to be null`,
  `error: ${LOCKED}`,
  `Expected: null\nReceived: "${BILLING}"`,
  `AssertionError: expected "${BUDGET}" to equal "ok"`,
  `error: ${BUDGET}`,
];

/** The job was not started, for a reason that is not the account cause the message goes on to name. */
const RULED_OUT = [
  'The job was not started because no runner matched, not because your account is locked due to a billing issue.',
  'The job was not started because no runner matched, not because recent account payments have failed or your spending limit needs to be increased.',
  'The job was not started because no runner matched, not because an Actions budget is preventing further use.',
];

const REPO = 'o/r';
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

type Run = {
  id: number;
  name: string;
  head_sha?: string;
  conclusion?: string | null;
  app?: string;
};

/**
 * A fake tracker holding check runs by commit and annotations by check run. It answers the two
 * endpoints the reader asks, a page at a time as GitHub does: every page under `--paginate`, the
 * first page only without it, an object to a line as `--jq` prints them. Anything else throws.
 */
function tracker(
  world: {
    runs?: Record<string, Run[]>;
    annotations?: Record<number, Array<{ message: unknown }>>;
    /** Raw answers by path prefix, for output no well-formed tracker would give. */
    raw?: Record<string, string | Error>;
  } = {},
) {
  const asked: string[] = [];
  const read = (argv: string[]): string => {
    const path = argv.find((arg) => arg.startsWith('repos/')) ?? '';
    asked.push(path);
    if (argv[0] !== 'gh' || argv[1] !== 'api' || !argv.includes('--jq'))
      throw new Error(`unexpected read: ${argv.join(' ')}`);
    const [route, search = ''] = path.split('?');
    for (const [prefix, answer] of Object.entries(world.raw ?? {})) {
      if (!route.startsWith(prefix)) continue;
      if (answer instanceof Error) throw answer;
      return answer;
    }
    const perPage = Number(new URLSearchParams(search).get('per_page') ?? 30);
    const paged = <T>(all: T[]) => (argv.includes('--paginate') ? all : all.slice(0, perPage));
    const lines = (all: unknown[]) => all.map((row) => JSON.stringify(row)).join('\n');

    const commit = route.match(/^repos\/([^/]+\/[^/]+)\/commits\/([^/]+)\/check-runs$/);
    if (commit) {
      if (commit[1] !== REPO) throw new Error(`HTTP 404: ${path}`);
      return lines(
        paged(world.runs?.[commit[2]] ?? []).map((run) => ({
          id: run.id,
          name: run.name,
          sha: run.head_sha ?? commit[2],
          conclusion: run.conclusion === undefined ? 'failure' : run.conclusion,
          app: run.app ?? 'github-actions',
        })),
      );
    }
    const run = route.match(/^repos\/([^/]+\/[^/]+)\/check-runs\/(\d+)\/annotations$/);
    if (run) {
      if (run[1] !== REPO) throw new Error(`HTTP 404: ${path}`);
      return lines(paged(world.annotations?.[Number(run[2])] ?? []));
    }
    throw new Error(`unexpected read: ${argv.join(' ')}`);
  };
  return { read, asked };
}

const QUERY = { repo: REPO, sha: SHA, failedChecks: ['build'] };

describe('the account-refusal classifier', () => {
  it('names both causes of the ambiguous billing message, and neither alone', () => {
    expect(refusalCause(BILLING)).toBe('billing or spending limit');
  });

  it('names a locked account as its own cause', () => {
    expect(refusalCause(LOCKED)).toBe('account locked for a billing issue');
  });

  it('names an Actions budget as its own cause', () => {
    expect(refusalCause(BUDGET)).toBe('Actions budget');
    expect(refusalCause(BUDGET.slice(0, -1))).toBe('Actions budget');
    expect(refusalCause(BUDGET.toLowerCase().replace(/ /g, '\n  '))).toBe('Actions budget');
  });

  it('reads a message wrapped across lines', () => {
    expect(refusalCause(BILLING.replace(/ /g, '\n  '))).toBe('billing or spending limit');
  });

  it('recognizes nothing in an ordinary failure, an empty message, or an unrelated one', () => {
    expect(refusalCause(ORDINARY)).toBeNull();
    expect(refusalCause('')).toBeNull();
    expect(refusalCause('The job was not started because no runner matched the label.')).toBeNull();
  });

  it('reads a message with whitespace around it, and in another letter case', () => {
    expect(refusalCause(`\n  ${LOCKED}\n`)).toBe('account locked for a billing issue');
    expect(refusalCause(LOCKED.replace(/ /g, '\t\n'))).toBe('account locked for a billing issue');
    expect(refusalCause(BILLING.toUpperCase())).toBe('billing or spending limit');
  });

  it('reads a cause that ends the message with no full stop', () => {
    expect(refusalCause(LOCKED.slice(0, -1))).toBe('account locked for a billing issue');
  });

  it('requires the message to say the job never started', () => {
    expect(
      refusalCause(
        'expected "recent account payments have failed or your spending limit needs to be increased" to equal "ok"',
      ),
    ).toBeNull();
  });

  it('recognizes nothing in a message that only quotes a complete refusal', () => {
    for (const quoted of QUOTED) expect(refusalCause(quoted)).toBeNull();
  });

  it('recognizes nothing when the account cause is named to rule it out', () => {
    for (const ruledOut of RULED_OUT) expect(refusalCause(ruledOut)).toBeNull();
  });

  it('recognizes nothing when the sentence runs on past the cause', () => {
    expect(
      refusalCause(
        'The job was not started because your account is locked due to a billing issue is the text the fixture must not match',
      ),
    ).toBeNull();
    expect(
      refusalCause(
        'The job was not started because your account is locked due to a billing issue, or so the stub says',
      ),
    ).toBeNull();
    expect(
      refusalCause(
        'The job was not started because your account is locked due to a billing issue.txt was not found',
      ),
    ).toBeNull();
    expect(
      refusalCause(
        'The job was not started because an Actions budget is preventing further use of the runner pool',
      ),
    ).toBeNull();
  });
});

describe('the account-refusal reader', () => {
  it('names GitHub Actions and the evidenced cause for the quoted billing refusal', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: [{ message: BILLING }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toEqual({
      provider: 'GitHub Actions',
      causes: ['billing or spending limit'],
      reason: 'GitHub Actions refused to run the checks (billing or spending limit)',
      evidence: [
        { check: 'build', checkRunId: 7, cause: 'billing or spending limit', message: BILLING },
      ],
      unevidenced: [],
    });
  });

  it('names GitHub Actions and the budget cause for a job an Actions budget stopped', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: [{ message: BUDGET }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toEqual({
      provider: 'GitHub Actions',
      causes: ['Actions budget'],
      reason: 'GitHub Actions refused to run the checks (Actions budget)',
      evidence: [{ check: 'build', checkRunId: 7, cause: 'Actions budget', message: BUDGET }],
      unevidenced: [],
    });
  });

  it('asks for the supplied repository and landing head, then for the failed run under the failed name', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: [{ message: BILLING }] },
    });
    readActionsRefusal(QUERY, t.read);
    expect(t.asked).toEqual([
      `repos/${REPO}/commits/${SHA}/check-runs?per_page=100&filter=latest`,
      `repos/${REPO}/check-runs/7/annotations?per_page=100`,
    ]);
  });

  it('recognizes nothing in an ordinary code failure', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: [{ message: ORDINARY }, { message: 'src/a.ts(3,1): error TS2304' }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
  });

  it('recognizes nothing in a failure whose annotation quotes a complete refusal', () => {
    for (const message of QUOTED) {
      const t = tracker({
        runs: { [SHA]: [{ id: 7, name: 'build' }] },
        annotations: { 7: [{ message }] },
      });
      expect(readActionsRefusal(QUERY, t.read)).toBeNull();
      expect(t.asked).toHaveLength(2);
    }
  });

  it('recognizes nothing in an unstarted job whose annotation rules the account cause out', () => {
    for (const message of RULED_OUT) {
      const t = tracker({
        runs: { [SHA]: [{ id: 7, name: 'build' }] },
        annotations: { 7: [{ message }] },
      });
      expect(readActionsRefusal(QUERY, t.read)).toBeNull();
      expect(t.asked).toHaveLength(2);
    }
  });

  it('reads past a quoted refusal to a genuine one on the same run, and keeps the genuine message', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: {
        7: [{ message: QUOTED[0] }, { message: `  ${LOCKED.replace(/ /g, '\n ')}\n` }],
      },
    });
    expect(readActionsRefusal(QUERY, t.read)?.evidence).toEqual([
      {
        check: 'build',
        checkRunId: 7,
        cause: 'account locked for a billing issue',
        message: LOCKED,
      },
    ]);
  });

  it('ignores a same-named check from another provider, and never reads its annotations', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build', app: 'circleci-checks' }] },
      annotations: { 7: [{ message: BILLING }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
    expect(t.asked).toHaveLength(1);
  });

  it('ignores a refusal on another commit', () => {
    const t = tracker({
      runs: { [OTHER_SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: [{ message: BILLING }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
    expect(t.asked).toEqual([`repos/${REPO}/commits/${SHA}/check-runs?per_page=100&filter=latest`]);
  });

  it('ignores a run the listing returns for a head that is not the landing head', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build', head_sha: OTHER_SHA }] },
      annotations: { 7: [{ message: BILLING }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
    expect(t.asked).toHaveLength(1);
  });

  it('ignores a refused check nobody named as failed', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'deploy' }] },
      annotations: { 7: [{ message: BILLING }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
    expect(t.asked).toHaveLength(1);
  });

  it('reads only runs that failed: not a passed, skipped, cancelled, or unfinished one', () => {
    for (const conclusion of ['success', 'neutral', 'skipped', 'cancelled', null, '']) {
      const t = tracker({
        runs: { [SHA]: [{ id: 7, name: 'build', conclusion }] },
        annotations: { 7: [{ message: BILLING }] },
      });
      expect(readActionsRefusal(QUERY, t.read)).toBeNull();
      expect(t.asked).toHaveLength(1);
    }
  });

  it('recognizes nothing when the head carries no check run, as with a legacy status', () => {
    expect(readActionsRefusal(QUERY, tracker().read)).toBeNull();
  });

  it('recognizes nothing when the failed run carries no annotation', () => {
    const t = tracker({ runs: { [SHA]: [{ id: 7, name: 'build' }] } });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
  });

  it('recognizes nothing when the check runs cannot be read', () => {
    const t = tracker({ raw: { [`repos/${REPO}/commits/`]: new Error('HTTP 502') } });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
  });

  it('recognizes nothing when the annotations cannot be read', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      raw: { [`repos/${REPO}/check-runs/7/`]: new Error('HTTP 403') },
    });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
  });

  it('recognizes nothing in malformed check runs', () => {
    for (const raw of [
      'not json',
      '[]',
      '"build"',
      JSON.stringify({
        id: '7',
        name: 'build',
        sha: SHA,
        conclusion: 'failure',
        app: 'github-actions',
      }),
      JSON.stringify({ id: 7, name: null, sha: SHA, conclusion: 'failure', app: 'github-actions' }),
      JSON.stringify({ id: 7, name: 'build', sha: SHA, conclusion: 'failure' }),
    ]) {
      const t = tracker({
        raw: { [`repos/${REPO}/commits/`]: raw },
        annotations: { 7: [{ message: BILLING }] },
      });
      expect(readActionsRefusal(QUERY, t.read)).toBeNull();
    }
  });

  it('recognizes nothing in malformed annotations', () => {
    for (const raw of ['not json', `${JSON.stringify({ message: BILLING })}\n{`, '{"message":7}']) {
      const t = tracker({
        runs: { [SHA]: [{ id: 7, name: 'build' }] },
        raw: { [`repos/${REPO}/check-runs/7/`]: raw },
      });
      expect(readActionsRefusal(QUERY, t.read)).toBeNull();
    }
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: [{ message: null }, { message: { text: BILLING } }] },
    });
    expect(readActionsRefusal(QUERY, t.read)).toBeNull();
  });

  it('reads nothing at all without a repository, a head, or a failed check', () => {
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: [{ message: BILLING }] },
    });
    expect(readActionsRefusal({ ...QUERY, failedChecks: [] }, t.read)).toBeNull();
    expect(readActionsRefusal({ ...QUERY, sha: '' }, t.read)).toBeNull();
    expect(readActionsRefusal({ ...QUERY, repo: '' }, t.read)).toBeNull();
    expect(t.asked).toEqual([]);
  });

  it('finds a refusal annotation beyond the first page of annotations', () => {
    const annotations = Array.from({ length: 250 }, (_, i) => ({ message: `warning ${i}` }));
    annotations[230] = { message: BILLING };
    const t = tracker({
      runs: { [SHA]: [{ id: 7, name: 'build' }] },
      annotations: { 7: annotations },
    });
    expect(readActionsRefusal(QUERY, t.read)?.evidence).toEqual([
      { check: 'build', checkRunId: 7, cause: 'billing or spending limit', message: BILLING },
    ]);
  });

  it('finds the failed run beyond the first page of check runs', () => {
    const runs: Run[] = Array.from({ length: 250 }, (_, i) => ({
      id: 1000 + i,
      name: `shard ${i}`,
      conclusion: 'success',
    }));
    runs[230] = { id: 7, name: 'build' };
    const t = tracker({ runs: { [SHA]: runs }, annotations: { 7: [{ message: BILLING }] } });
    expect(readActionsRefusal(QUERY, t.read)?.evidence.map((e) => e.checkRunId)).toEqual([7]);
    expect(t.asked).toHaveLength(2);
  });

  it('keeps each refusal with its own check, and lists the failed checks it found no refusal for', () => {
    const t = tracker({
      runs: {
        [SHA]: [
          { id: 7, name: 'build' },
          { id: 8, name: 'lint' },
          { id: 9, name: 'test', conclusion: 'timed_out' },
        ],
      },
      annotations: {
        7: [{ message: ORDINARY }, { message: BILLING }],
        8: [{ message: ORDINARY }],
        9: [{ message: LOCKED }],
      },
    });
    const refusal = readActionsRefusal(
      { ...QUERY, failedChecks: ['build', 'lint', 'test', 'build', 'absent'] },
      t.read,
    );
    expect(refusal?.evidence).toEqual([
      { check: 'build', checkRunId: 7, cause: 'billing or spending limit', message: BILLING },
      {
        check: 'test',
        checkRunId: 9,
        cause: 'account locked for a billing issue',
        message: LOCKED,
      },
    ]);
    expect(refusal?.causes).toEqual([
      'billing or spending limit',
      'account locked for a billing issue',
    ]);
    expect(refusal?.reason).toBe(
      'GitHub Actions refused to run the checks (billing or spending limit; account locked for a billing issue)',
    );
    expect(refusal?.unevidenced).toEqual(['lint', 'absent']);
  });

  it('still answers for one check when the annotations of another cannot be read', () => {
    const t = tracker({
      runs: {
        [SHA]: [
          { id: 7, name: 'build' },
          { id: 8, name: 'lint' },
        ],
      },
      annotations: { 8: [{ message: BILLING }] },
      raw: { [`repos/${REPO}/check-runs/7/`]: new Error('HTTP 500') },
    });
    const refusal = readActionsRefusal({ ...QUERY, failedChecks: ['build', 'lint'] }, t.read);
    expect(refusal?.evidence.map((e) => e.check)).toEqual(['lint']);
    expect(refusal?.unevidenced).toEqual(['build']);
  });
});
