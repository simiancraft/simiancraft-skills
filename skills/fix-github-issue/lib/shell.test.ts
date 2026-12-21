import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { Context } from './context.ts';
import { sh, TransportFailure, transportFailureIn } from './shell.ts';

const ctx = { project: { repo: 'o/r' }, repoRoot: '.' } as unknown as Context;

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
      'HTTP 502: Bad Gateway (https://api.github.com/graphql)',
      'gh: Server Error (HTTP 503)',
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
    ])
      expect([text, transportFailureIn(text)]).toEqual([text, false]);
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
