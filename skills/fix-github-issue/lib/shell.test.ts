import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { Context } from './context.ts';
import { readThroughOutage, sh, TransportFailure, transportFailureIn } from './shell.ts';

const ctx = { project: { repo: 'o/r' }, repoRoot: '.' } as unknown as Context;

/** A dial that found no way to the host, as Go's network library words the two cases. */
const NO_WAY_TO_THE_HOST = [
  'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: connect: network is unreachable',
  'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: connect: no route to host',
];
/** A refusal the server did send, whose detail quotes an outage: the status line is gh's, the next line the server's. */
const REFUSAL_QUOTING_AN_OUTAGE =
  'HTTP 422: Validation Failed (https://api.github.com/graphql)\nerror connecting to api.github.com: connection refused, HTTP 502';

/** Every command fails with `stderr`; the calls made are returned for counting. */
function failing(stderr: string) {
  return spyOn(Bun, 'spawnSync').mockImplementation((() => ({
    exitCode: 1,
    stdout: Buffer.from(''),
    stderr: Buffer.from(stderr),
  })) as unknown as typeof Bun.spawnSync);
}

describe('what a failed command says about the tracker', () => {
  it('reads a connection that failed, timed out, or met a server error as a transport failure', () => {
    for (const text of [
      'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com',
      'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host',
      'Get "https://api.github.com/repos/o/r/pulls/1": net/http: TLS handshake timeout',
      'Post "https://api.github.com/graphql": context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
      'Post "https://api.github.com/graphql": read tcp 10.0.0.2:50000->140.82.112.6:443: read: connection reset by peer',
      'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: i/o timeout',
      'Post "https://api.github.com/graphql": unexpected EOF',
      ...NO_WAY_TO_THE_HOST,
      'HTTP 502: Bad Gateway (https://api.github.com/graphql)',
      'gh: Server Error (HTTP 502)',
      'gh: Service unavailable (HTTP 503)',
      // `gh api` with no `--jq`, answered with a gateway's HTML error page: the status and no message.
      'gh: HTTP 502',
      'gh: HTTP 503',
    ])
      expect([text, transportFailureIn(text)]).toEqual([text, true]);
  });

  it('reads an answer the tracker did give as no transport failure', () => {
    for (const text of [
      'no pull requests found for branch "fix/thing-1"',
      'GraphQL: Could not resolve to a PullRequest with the number of 99999. (repository.pullRequest)',
      'HTTP 404: Not Found (https://api.github.com/repos/o/r/pulls/99999)',
      'HTTP 422: Validation Failed (https://api.github.com/repos/o/r/issues/1/labels)',
      'failed to parse jq expression (line 1, column 9): unexpected EOF',
      // `gh api --jq` answered with a gateway's HTML error page: the body went to the JSON parser
      // and no status was printed, so nothing here says outage. A poll reads without `--jq`.
      "invalid character '<' looking for beginning of value",
    ])
      expect([text, transportFailureIn(text)]).toEqual([text, false]);
  });

  it('judges an answer by its status alone: a refusal that quotes an outage is still a refusal', () => {
    for (const text of [
      REFUSAL_QUOTING_AN_OUTAGE,
      // `gh api` puts the server's message before the status, on one line.
      'gh: error connecting to api.github.com: connection refused, HTTP 502 (HTTP 422)',
    ])
      expect([text, transportFailureIn(text)]).toEqual([text, false]);
    // The other way about: a server error stays one whatever its message quotes.
    expect(transportFailureIn('gh: upstream answered HTTP 404 (HTTP 502)')).toBe(true);
  });
});

describe('the retrying shell, on a gh command the tracker never answered', () => {
  let spy: ReturnType<typeof failing> | undefined;
  afterEach(() => spy?.mockRestore());
  const thrownBy = (cmd: string[]): Error => {
    try {
      sh(ctx, cmd);
    } catch (error) {
      return error as Error;
    }
    throw new Error('the command did not fail');
  };

  it('throws a transport failure carrying the command and what gh printed, without asking again itself', () => {
    spy = failing('error connecting to api.github.com\n');
    const error = thrownBy(['gh', 'pr', 'view', '7', '--json', 'statusCheckRollup,headRefOid']);
    expect(error).toBeInstanceOf(TransportFailure);
    expect(error.message).toBe(
      'gh pr view 7 --json statusCheckRollup,headRefOid\nerror connecting to api.github.com',
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('throws a transport failure for a dial that found no way to the host', () => {
    for (const text of NO_WAY_TO_THE_HOST) {
      spy = failing(`${text}\n`);
      const error = thrownBy(['gh', 'pr', 'view', '7', '--json', 'statusCheckRollup,headRefOid']);
      expect([text, error instanceof TransportFailure]).toEqual([text, true]);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    }
  });

  it('throws a transport failure for a gateway HTML error page on a gh api read that carries no --jq', () => {
    const read = ['gh', 'api', '--paginate', '--slurp', 'repos/o/r/commits/h/check-suites'];
    for (const status of ['502', '503']) {
      spy = failing(`gh: HTTP ${status}\n`);
      const error = thrownBy(read);
      expect([status, error instanceof TransportFailure]).toEqual([status, true]);
      expect(error.message).toBe(`${read.join(' ')}\ngh: HTTP ${status}`);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    }
  });

  it('throws an ordinary error for the same page under --jq, where gh prints a parse error and no status', () => {
    spy = failing("invalid character '<' looking for beginning of value\n");
    const error = thrownBy([
      'gh',
      'api',
      '--paginate',
      'repos/o/r/commits/h/check-suites',
      '--jq',
      '.',
    ]);
    expect(error).not.toBeInstanceOf(TransportFailure);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('throws an ordinary error for a refusal the server sent, even when its detail quotes an outage', () => {
    spy = failing(`${REFUSAL_QUOTING_AN_OUTAGE}\n`);
    const error = thrownBy(['gh', 'pr', 'view', '7', '--json', 'statusCheckRollup,headRefOid']);
    expect(error).not.toBeInstanceOf(TransportFailure);
    expect(error.message).toContain('HTTP 422: Validation Failed');
  });

  it('throws an ordinary error for an answer gh did get', () => {
    spy = failing('no pull requests found for branch "fix/thing-1"\n');
    expect(thrownBy(['gh', 'pr', 'view', '7'])).not.toBeInstanceOf(TransportFailure);
  });

  it('judges what gh printed, not the command line: a comment body quoting an outage is not one', () => {
    spy = failing(
      'HTTP 422: Validation Failed (https://api.github.com/repos/o/r/issues/1/comments)\n',
    );
    const error = thrownBy([
      'gh',
      'issue',
      'comment',
      '1',
      '--body',
      'the poll answered: error connecting to api.github.com (HTTP 502)',
    ]);
    expect(error).not.toBeInstanceOf(TransportFailure);
  });

  it('leaves a failure of any other command as it was, whatever it printed: a hook under git can print anything', () => {
    spy = failing('pre-push hook: test failed: connect ECONNREFUSED 127.0.0.1:5432\n');
    expect(thrownBy(['git', 'push', 'origin', 'HEAD'])).not.toBeInstanceOf(TransportFailure);
  });
});

describe('a read made through an outage, by the retrying shell', () => {
  let spy: ReturnType<typeof spyOn> | undefined;
  afterEach(() => spy?.mockRestore());
  /** A clock the test owns, and the lines said while waiting on it. */
  const waiting = () => {
    const state = { clock: 0, said: [] as string[] };
    const io = {
      now: () => state.clock,
      sleep: async (ms: number) => {
        state.clock += ms;
      },
    };
    return { state, io, say: (message: string) => state.said.push(message) };
  };
  const view = ['gh', 'pr', 'view', '7', '--json', 'statusCheckRollup,headRefOid'];

  it('reads again after a dial that found no way to the host, and returns the answer once there is one', async () => {
    for (const text of NO_WAY_TO_THE_HOST) {
      let spawned = 0;
      spy = spyOn(Bun, 'spawnSync').mockImplementation((() =>
        ++spawned <= 2
          ? { exitCode: 1, stdout: Buffer.from(''), stderr: Buffer.from(`${text}\n`) }
          : {
              exitCode: 0,
              stdout: Buffer.from('answered\n'),
              stderr: Buffer.from(''),
            }) as unknown as typeof Bun.spawnSync);
      const { state, io, say } = waiting();
      expect(await readThroughOutage(() => sh(ctx, view), say, io)).toBe('answered');
      expect(spawned).toBe(3);
      expect(state.clock).toBe(15_000);
      expect(state.said).toEqual([
        `the tracker could not be reached (${text}); reading again in 5s`,
        `the tracker could not be reached (${text}); reading again in 10s`,
      ]);
      spy.mockRestore();
    }
  });

  it('throws a refusal that quotes an outage at once: one read, no wait', async () => {
    spy = failing(`${REFUSAL_QUOTING_AN_OUTAGE}\n`);
    const { state, io, say } = waiting();
    const thrown = await readThroughOutage(() => sh(ctx, view), say, io).catch((error) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(TransportFailure);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(state.clock).toBe(0);
    expect(state.said).toEqual([]);
  });
});
