import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { Context } from './context.ts';
import { type GhAnswer, scriptedGh } from './scripted-gh.fixture.ts';
import {
  apiWaiting,
  beginStop,
  finishDespiteStop,
  ghWaiting,
  mutate,
  mutateWaiting,
  RATE_LIMIT_WAITS_MS,
  RateLimited,
  RateLimitWaitExhausted,
  RunStopping,
  rateLimitedIn,
  resetStop,
  sh,
  TransportFailure,
} from './shell.ts';

/** Each of the three refusals for rate, as `gh` words it, and each again in another case. */
const REFUSALS = [
  'GraphQL: was submitted too quickly (addComment)',
  'HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (https://api.github.com/repos/o/r/issues/7/labels)',
  'gh: API rate limit exceeded for user ID 1. (HTTP 403)',
  'GRAPHQL: WAS SUBMITTED TOO QUICKLY (ADDCOMMENT)',
  'HTTP 403: You have exceeded a Secondary Rate Limit.',
  'gh: api rate limit exceeded for user id 1. (HTTP 403)',
];
const NOT_FOUND =
  'GraphQL: Could not resolve to an Issue with the number of 99999. (repository.issue)';
const ALL_WAITS = RATE_LIMIT_WAITS_MS.reduce((sum, ms) => sum + ms, 0);

const refused = (stderr: string): GhAnswer => ({ stderr: `${stderr}\n` });
const answered = (stdout = ''): GhAnswer => ({ stdout: `${stdout}\n` });
/** Refuses the first `times` asks with `stderr`, then answers. */
const refusing =
  (stderr: string, times: number, then = 'answered') =>
  (_args: string[], ask: number): GhAnswer =>
    ask <= times ? refused(stderr) : answered(then);

let gh: ReturnType<typeof scriptedGh> | undefined;
afterEach(() => {
  gh?.restore();
  gh = undefined;
  resetStop();
});

/** A context on the scripted clock, and every line it logged. */
function context(over: Partial<Context> = {}) {
  const logged: string[] = [];
  const ctx = {
    project: { repo: 'o/r' },
    repoRoot: '.',
    dryRun: false,
    dryRunLog: [],
    log: (line: string) => logged.push(line),
    sleep: (ms: number) => (gh as ReturnType<typeof scriptedGh>).sleep(ms),
    ...over,
  } as unknown as Context;
  return { ctx, logged };
}

const view = ['issue', 'view', '7', '--json', 'labels'];
const pinned = [...view, '-R', 'o/r'];
const comment = ['gh', 'issue', 'comment', '7', '--body', 'coded'];
const commentPinned = [...comment.slice(1), '-R', 'o/r'];

describe('what a failed gh command says about rate', () => {
  it('reads each of the three refusals, in any case', () => {
    for (const text of REFUSALS) expect([text, rateLimitedIn(text)]).toEqual([text, true]);
  });

  it('reads git contention, a transport failure, and an answer as no refusal for rate', () => {
    for (const text of [
      "fatal: Unable to create '/repo/.git/index.lock': File exists.",
      'error: cannot lock ref',
      'error connecting to api.github.com',
      'HTTP 422: Validation Failed (https://api.github.com/repos/o/r/issues/1/labels)',
      NOT_FOUND,
    ])
      expect([text, rateLimitedIn(text)]).toEqual([text, false]);
  });
});

describe('the synchronous shell', () => {
  let sleeps: ReturnType<typeof spyOn> | undefined;
  let spawns: ReturnType<typeof spyOn> | undefined;
  afterEach(() => {
    sleeps?.mockRestore();
    spawns?.mockRestore();
  });
  const thrownBy = (ctx: Context, cmd: string[]): Error => {
    try {
      sh(ctx, cmd);
    } catch (error) {
      return error as Error;
    }
    throw new Error('the command did not fail');
  };

  it('throws RateLimited for a refused gh command on the first refusal, without sleeping', () => {
    sleeps = spyOn(Bun, 'sleepSync').mockImplementation(() => {});
    for (const text of REFUSALS) {
      gh = scriptedGh(() => refused(text));
      const error = thrownBy(context().ctx, ['gh', ...view]);
      expect([text, error instanceof RateLimited]).toEqual([text, true]);
      expect(error).not.toBeInstanceOf(RateLimitWaitExhausted);
      expect(error.message).toBe(`gh ${view.join(' ')}\n${text}`);
      expect(gh.asked).toEqual([pinned]);
      gh.restore();
    }
    expect(sleeps).not.toHaveBeenCalled();
  });

  /** `git` fails with `stderr` for its first `times` runs, then prints `done`. */
  const git = (stderr: string, times: number) => {
    let runs = 0;
    spawns = spyOn(Bun, 'spawnSync').mockImplementation((() =>
      ++runs <= times
        ? { exitCode: 1, stdout: Buffer.from(''), stderr: Buffer.from(`${stderr}\n`) }
        : {
            exitCode: 0,
            stdout: Buffer.from('done\n'),
            stderr: Buffer.from(''),
          }) as unknown as typeof Bun.spawnSync);
    return () => runs;
  };

  it('still asks git again after 0.5, 1, and 2 seconds of lock contention', () => {
    for (const text of [
      "fatal: Unable to create '/repo/.git/index.lock': File exists.",
      "error: cannot lock ref 'refs/heads/fix/thing-1': is at 1111 but expected 2222",
      "fatal: unable to create '/repo/.git/worktrees/issue-1/HEAD.lock'",
      "fatal: update_ref failed for ref 'refs/heads/x': reference already exists",
    ]) {
      sleeps = spyOn(Bun, 'sleepSync').mockImplementation(() => {});
      const runs = git(text, 3);
      expect(sh(context().ctx, ['git', 'worktree', 'add', 'lane'])).toBe('done');
      expect([text, runs()]).toEqual([text, 4]);
      expect(sleeps.mock.calls).toEqual([[500], [1000], [2000]]);
      sleeps.mockRestore();
      spawns?.mockRestore();
    }
  });

  it('gives up on a git lock that outlasts the three waits, as an ordinary error', () => {
    sleeps = spyOn(Bun, 'sleepSync').mockImplementation(() => {});
    const runs = git('error: cannot lock ref', 99);
    const error = thrownBy(context().ctx, ['git', 'fetch', 'origin']);
    expect(error).not.toBeInstanceOf(RateLimited);
    expect(runs()).toBe(4);
    expect(sleeps.mock.calls).toEqual([[500], [1000], [2000]]);
  });

  it('reads a refusal for rate in gh alone: any other command that prints one fails once, as an ordinary error', () => {
    sleeps = spyOn(Bun, 'sleepSync').mockImplementation(() => {});
    const runs = git('pre-push hook: the API rate limit test failed', 99);
    const error = thrownBy(context().ctx, ['git', 'push', 'origin', 'HEAD']);
    expect(error).not.toBeInstanceOf(RateLimited);
    expect(runs()).toBe(1);
    expect(sleeps).not.toHaveBeenCalled();
  });
});

describe('a gh command that waits out a refusal for rate', () => {
  it('asks the refused command again after 60 and then 120 seconds, and returns its answer', async () => {
    for (const text of REFUSALS) {
      gh = scriptedGh(refusing(text, 2));
      const { ctx, logged } = context();
      expect(await ghWaiting(ctx, view)).toBe('answered');
      expect(gh.asked).toEqual([pinned, pinned, pinned]);
      expect(gh.elapsed).toBe(180_000);
      expect(logged).toEqual([
        `  GitHub refused for rate (${text}); asking again in 60s`,
        `  GitHub refused for rate (${text}); asking again in 120s`,
      ]);
      gh.restore();
    }
  });

  it('answers at once when nothing refuses: one ask, no wait', async () => {
    gh = scriptedGh(() => answered('  padded  '));
    const { ctx, logged } = context();
    expect(await ghWaiting(ctx, view)).toBe('padded');
    expect(gh.asked).toEqual([pinned]);
    expect(gh.elapsed).toBe(0);
    expect(logged).toEqual([]);
  });

  it('throws RateLimitWaitExhausted for a refusal that outlasts both waits, after three asks', async () => {
    for (const text of REFUSALS) {
      gh = scriptedGh(() => refused(text));
      const error = await ghWaiting(context().ctx, view).catch((thrown) => thrown);
      expect([text, error instanceof RateLimitWaitExhausted]).toEqual([text, true]);
      expect(error).not.toBeInstanceOf(RunStopping);
      expect(error).not.toBeInstanceOf(RateLimited);
      expect(error.message).toBe(
        `gh ${view.join(' ')}\n${text}\nstill refused for rate after 2 waits (180s)`,
      );
      expect(error.cause).toBeInstanceOf(RateLimited);
      expect(gh.asked).toEqual([pinned, pinned, pinned]);
      expect(gh.elapsed).toBe(ALL_WAITS);
      gh.restore();
    }
  });

  it('throws an unrelated failure as it came, at once: one ask, no wait', async () => {
    gh = scriptedGh(() => refused(NOT_FOUND));
    const error = await ghWaiting(context().ctx, view).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(Error);
    for (const kind of [RateLimited, RateLimitWaitExhausted, RunStopping, TransportFailure])
      expect(error).not.toBeInstanceOf(kind);
    expect(error.message).toBe(`gh ${view.join(' ')}\n${NOT_FOUND}`);
    expect(gh.asked).toEqual([pinned]);
    expect(gh.elapsed).toBe(0);
  });

  it('throws a transport failure as one, at once: an outage is not a refusal for rate', async () => {
    gh = scriptedGh(() => refused('error connecting to api.github.com'));
    const error = await ghWaiting(context().ctx, view).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(TransportFailure);
    expect(gh.asked).toEqual([pinned]);
    expect(gh.elapsed).toBe(0);
  });

  it('throws an unrelated failure that follows a refusal, without waiting again', async () => {
    gh = scriptedGh((_args, ask) => refused(ask === 1 ? REFUSALS[0] : NOT_FOUND));
    const error = await ghWaiting(context().ctx, view).catch((thrown) => thrown);
    expect(error).not.toBeInstanceOf(RateLimitWaitExhausted);
    expect(error.message).toContain(NOT_FOUND);
    expect(gh.asked).toHaveLength(2);
    expect(gh.elapsed).toBe(60_000);
  });

  it('asks only the refused command again, never one that was answered before it', async () => {
    const list = ['issue', 'list', '--json', 'number'];
    gh = scriptedGh((args, ask) =>
      args[1] === 'view' && ask === 2 ? refused(REFUSALS[0]) : answered(args[1]),
    );
    const { ctx } = context();
    expect(await ghWaiting(ctx, list)).toBe('list');
    expect(await ghWaiting(ctx, view)).toBe('view');
    expect(gh.asked).toEqual([[...list, '-R', 'o/r'], pinned, pinned]);
    expect(gh.elapsed).toBe(60_000);
  });

  it('stops waiting when the run is signalled during the wait, and never asks again', async () => {
    for (const at of [30_000, 60_000]) {
      gh = scriptedGh(() => refused(REFUSALS[0]));
      gh.at(at, beginStop);
      const error = await ghWaiting(context().ctx, view).catch((thrown) => thrown);
      expect([at, error instanceof RunStopping]).toEqual([at, true]);
      expect(gh.asked).toEqual([pinned]);
      expect(gh.elapsed).toBe(at);
      gh.restore();
      resetStop();
    }
  });

  it('stops during the second wait too: two asks, and no third', async () => {
    gh = scriptedGh(() => refused(REFUSALS[0]));
    gh.at(61_000, beginStop);
    const error = await ghWaiting(context().ctx, view).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(RunStopping);
    expect(gh.asked).toEqual([pinned, pinned]);
    expect(gh.elapsed).toBe(61_000);
  });

  it('asks nothing again after a stop that lands between the end of a wait and the retry, on either wait', async () => {
    for (const [at, asks] of [
      [60_000, 1],
      [180_000, 2],
    ]) {
      gh = scriptedGh(refusing(REFUSALS[0], asks));
      gh.at(at, () => queueMicrotask(() => queueMicrotask(beginStop)));
      const error = await ghWaiting(context().ctx, view).catch((thrown) => thrown);
      expect([at, error instanceof RunStopping]).toEqual([at, true]);
      expect(gh.asked).toHaveLength(asks);
      expect(gh.elapsed).toBe(at);
      gh.restore();
      resetStop();
    }
  });

  it('does not wait at all for a command refused once the run is already stopping', async () => {
    gh = scriptedGh(() => refused(REFUSALS[0]));
    beginStop();
    const { ctx, logged } = context();
    const error = await ghWaiting(ctx, view).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(RunStopping);
    expect(gh.asked).toEqual([pinned]);
    expect(gh.elapsed).toBe(0);
    expect(logged).toEqual([]);
  });
});

describe('a gh api read that waits out a refusal for rate', () => {
  it('fills in the repository, takes no pin, and asks again after the wait', async () => {
    gh = scriptedGh(refusing(REFUSALS[2], 1, '[]'));
    expect(await apiWaiting(context().ctx, 'repos/{repo}/issues/7/timeline', ['--paginate'])).toBe(
      '[]',
    );
    const call = ['api', 'repos/o/r/issues/7/timeline', '--paginate'];
    expect(gh.asked).toEqual([call, call]);
    expect(gh.elapsed).toBe(60_000);
  });

  it('throws RateLimitWaitExhausted when the refusal outlasts both waits', async () => {
    gh = scriptedGh(() => refused(REFUSALS[2]));
    const error = await apiWaiting(context().ctx, 'user').catch((thrown) => thrown);
    expect(error).toBeInstanceOf(RateLimitWaitExhausted);
    expect(gh.asked).toHaveLength(3);
    expect(gh.elapsed).toBe(ALL_WAITS);
  });
});

describe('a mutation that waits out a refusal for rate', () => {
  it('writes again after each wait until GitHub takes it, and says the write once', async () => {
    gh = scriptedGh(refusing(REFUSALS[0], 2));
    const { ctx, logged } = context();
    await mutateWaiting(ctx, 'announce #7 coded', comment);
    expect(gh.asked).toEqual([commentPinned, commentPinned, commentPinned]);
    expect(gh.elapsed).toBe(180_000);
    expect(logged).toEqual([
      '  announce #7 coded',
      `  GitHub refused for rate (${REFUSALS[0]}); asking again in 60s`,
      `  GitHub refused for rate (${REFUSALS[0]}); asking again in 120s`,
    ]);
  });

  it('throws RateLimitWaitExhausted for a refusal that outlasts both waits, and an unrelated failure at once', async () => {
    gh = scriptedGh(() => refused(REFUSALS[0]));
    const exhausted = await mutateWaiting(context().ctx, 'announce', comment).catch((e) => e);
    expect(exhausted).toBeInstanceOf(RateLimitWaitExhausted);
    expect(gh.asked).toHaveLength(3);
    expect(gh.elapsed).toBe(ALL_WAITS);
    gh.restore();

    gh = scriptedGh(() => refused(NOT_FOUND));
    const failed = await mutateWaiting(context().ctx, 'announce', comment).catch((e) => e);
    for (const kind of [RateLimited, RateLimitWaitExhausted, RunStopping])
      expect(failed).not.toBeInstanceOf(kind);
    expect(failed.message).toContain(NOT_FOUND);
    expect(gh.asked).toHaveLength(1);
    expect(gh.elapsed).toBe(0);
  });

  it('records a dry run and runs nothing', async () => {
    gh = scriptedGh(() => refused(REFUSALS[0]));
    const { ctx, logged } = context({ dryRun: true });
    await mutateWaiting(ctx, 'announce #7 coded', comment);
    expect(ctx.dryRunLog).toEqual(['announce #7 coded']);
    expect(logged).toEqual(['  DRY RUN  announce #7 coded']);
    expect(gh.asked).toEqual([]);
    expect(gh.elapsed).toBe(0);
  });

  it('writes to an injected tracker instead of gh, and waits on its refusals the same way', async () => {
    gh = scriptedGh(() => refused('gh must not be asked'));
    const writes: Array<{ description: string; argv: string[] }> = [];
    const { ctx } = context({
      io: {
        write: (op) => {
          writes.push(op);
          if (writes.length <= 2) throw new RateLimited(`${op.argv.join(' ')}\n${REFUSALS[0]}`);
        },
      },
    });
    await mutateWaiting(ctx, 'announce #7 coded', comment);
    const op = { description: 'announce #7 coded', argv: comment };
    expect(writes).toEqual([op, op, op]);
    expect(gh.asked).toEqual([]);
    expect(gh.elapsed).toBe(180_000);
  });

  it('refuses a stopping run before the first write, as mutate does', async () => {
    gh = scriptedGh(() => answered());
    beginStop();
    const error = await mutateWaiting(context().ctx, 'announce #7 coded', comment).catch((e) => e);
    expect(error).toBeInstanceOf(RunStopping);
    expect(error.message).toBe('the run is stopping; not written: announce #7 coded');
    expect(gh.asked).toEqual([]);
  });

  it('lets a release and a confirmed merge record write once under a stop', async () => {
    gh = scriptedGh(() => answered());
    beginStop();
    const { ctx } = context();
    await mutateWaiting(ctx, 'release #7', comment, { whileStopping: true });
    await finishDespiteStop(() => mutateWaiting(ctx, 'close #7', comment));
    expect(gh.asked).toEqual([commentPinned, commentPinned]);
  });

  it('never writes a refused release again once the run is stopping: one write, no wait', async () => {
    gh = scriptedGh(() => refused(REFUSALS[0]));
    beginStop();
    const { ctx } = context();
    const released = await mutateWaiting(ctx, 'release #7', comment, {
      whileStopping: true,
    }).catch((e) => e);
    expect(released).toBeInstanceOf(RunStopping);
    const recorded = await finishDespiteStop(() => mutateWaiting(ctx, 'close #7', comment)).catch(
      (e) => e,
    );
    expect(recorded).toBeInstanceOf(RunStopping);
    expect(gh.asked).toEqual([commentPinned, commentPinned]);
    expect(gh.elapsed).toBe(0);
  });

  it('never writes again after a stop signalled during the wait', async () => {
    gh = scriptedGh(() => refused(REFUSALS[0]));
    gh.at(30_000, beginStop);
    const { ctx } = context();
    const error = await mutateWaiting(ctx, 'release #7', comment, { whileStopping: true }).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(RunStopping);
    expect(gh.asked).toEqual([commentPinned]);
    expect(gh.elapsed).toBe(30_000);
  });

  it('never writes again after a stop that lands between the end of the wait and the retry', async () => {
    gh = scriptedGh(refusing(REFUSALS[0], 1));
    // Two microtasks on: after the wait's own last check of the stop, before the write is made again.
    gh.at(60_000, () => queueMicrotask(() => queueMicrotask(beginStop)));
    const { ctx } = context();
    const error = await mutateWaiting(ctx, 'release #7', comment, { whileStopping: true }).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(RunStopping);
    expect(gh.asked).toEqual([commentPinned]);
    expect(gh.elapsed).toBe(60_000);
  });
});

describe('the synchronous mutation, unchanged', () => {
  it('throws RateLimited on the first refusal and waits for nothing', () => {
    gh = scriptedGh(() => refused(REFUSALS[0]));
    const { ctx, logged } = context();
    expect(() => mutate(ctx, 'announce #7 coded', comment)).toThrow(RateLimited);
    expect(gh.asked).toEqual([commentPinned]);
    expect(gh.elapsed).toBe(0);
    expect(logged).toEqual(['  announce #7 coded']);
  });

  it('keeps its dry run, its injected tracker, and its refusal of a stopping run', () => {
    gh = scriptedGh(() => refused('gh must not be asked'));
    const dry = context({ dryRun: true });
    mutate(dry.ctx, 'announce', comment);
    expect(dry.ctx.dryRunLog).toEqual(['announce']);

    const writes: unknown[] = [];
    const faked = context({ io: { write: (op) => writes.push(op) } });
    mutate(faked.ctx, 'announce', comment);
    expect(writes).toEqual([{ description: 'announce', argv: comment }]);

    beginStop();
    expect(() => mutate(faked.ctx, 'announce', comment)).toThrow(RunStopping);
    mutate(faked.ctx, 'release', comment, { whileStopping: true });
    expect(writes).toHaveLength(2);
    expect(gh.asked).toEqual([]);
  });
});

describe('the scripted gh', () => {
  it('answers gh alone: every other command runs for real', () => {
    gh = scriptedGh(() => answered('scripted'));
    const { ctx } = context();
    expect(sh(ctx, ['git', '--version'])).toStartWith('git version');
    expect(sh(ctx, ['gh', '--version'])).toBe('scripted');
    expect(gh.asked).toEqual([['--version', '-R', 'o/r']]);
  });
});
