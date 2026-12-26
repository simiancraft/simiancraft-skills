import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimMarker } from '../../carve-github-issue/lib/claims.ts';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import { readTree } from '../../carve-github-issue/lib/tree.ts';
import { PIPELINE_DEFAULTS } from './config.ts';
import type { Context } from './context.ts';
import { PROOF_FILE, VERDICT_FILE } from './control-files.ts';
import type { Issue, WorkerResult } from './pipeline.ts';
import {
  claimedMergeRefusal,
  claimHolder,
  findStranded,
  judgeLane,
  parkForInspection,
  resumeStranded,
  strandedVerdict,
} from './resume.ts';
import { RunStopping } from './shell.ts';
import { codedComment } from './work-markers.ts';

let scratch: string;
let repo: string;
let head: string;
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
};
const ctx = () => ({ repoRoot: repo, project: { worktreeRoot: 'wt', repo: 'o/r' } }) as Context;
function lane(issue: number) {
  const dir = join(repo, 'wt', `issue-${issue}`);
  git(repo, 'worktree', 'add', '-q', '-b', `fix/resume-${issue}`, dir, head);
  return dir;
}
beforeAll(() => {
  scratch = mkdtempSync(join(process.cwd(), '.resume-test-'));
  repo = join(scratch, 'repo');
  git(scratch, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(scratch, 'clone', '-q', join(scratch, 'origin.git'), repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD');
  head = git(repo, 'rev-parse', 'HEAD');
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('judgeLane', () => {
  it('does not read a head for a missing or dirty lane', () => {
    const read = () => {
      throw new Error('must not read');
    };
    expect(judgeLane(ctx(), 1, read)).toEqual({ kind: 'no-lane' });
    const dir = lane(2);
    writeFileSync(join(dir, 'unfinished.txt'), 'work');
    expect(judgeLane(ctx(), 2, read)).toMatchObject({
      kind: 'dirty',
      reason: expect.stringContaining('unfinished.txt'),
    });
  });

  it('recognizes the head and leaves an unpushed revision unpublished', () => {
    const dir = lane(3);
    git(dir, 'push', '-q', 'origin', 'HEAD');
    const before = git(repo, 'ls-remote', 'origin');
    expect(judgeLane(ctx(), 3, () => head)).toEqual({ kind: 'clean-at-head' });
    writeFileSync(join(dir, 'revision.txt'), 'revision');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'revision');
    const revision = git(dir, 'rev-parse', 'HEAD');
    const result = judgeLane(ctx(), 3, () => head);
    expect(result.kind).toBe('off-head');
    if (result.kind !== 'off-head') throw new Error('expected off-head');
    expect(result.reason).toContain(head);
    expect(result.reason).toContain(revision);
    expect(git(repo, 'ls-remote', 'origin')).toBe(before);
  });

  it('leaves a failed tracker read pending and tries again next time', () => {
    lane(4);
    expect(
      judgeLane(ctx(), 4, () => {
        throw new Error('offline');
      }),
    ).toMatchObject({ kind: 'unreadable' });
    expect(judgeLane(ctx(), 4, () => head)).toEqual({ kind: 'clean-at-head' });
    const stop = new RunStopping('stop');
    expect(() =>
      judgeLane(ctx(), 4, () => {
        throw stop;
      }),
    ).toThrow(stop);
  });

  it('names a failed local git read and never reads the tracker', () => {
    const dir = lane(5);
    rmSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git'), 'gitdir: missing-git-directory\n');
    expect(
      judgeLane(ctx(), 5, () => {
        throw new Error('must not read');
      }),
    ).toMatchObject({ kind: 'dirty', reason: expect.stringContaining('git status --porcelain') });
  });

  it('names a failed HEAD read', () => {
    lane(6);
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args.join(' ') === 'git rev-parse HEAD') throw new Error('head unavailable');
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      expect(judgeLane(ctx(), 6, () => head)).toMatchObject({
        kind: 'dirty',
        reason: expect.stringContaining('git rev-parse HEAD'),
      });
    } finally {
      spy.mockRestore();
    }
  });
});

it('claimHolder fails closed on a failed read and propagates a stop', () => {
  const io = new FakeTracker('bot', [fakeIssue(7)]);
  const context = { ...ctx(), io, runId: 'this-run', botLogin: 'bot' } as Context;
  const spy = spyOn(io, 'view').mockImplementation(() => {
    throw new Error('offline');
  });
  try {
    expect(claimHolder(context, 7, new Map())).toContain('unreadable claim');
    const stop = new RunStopping('stop');
    spy.mockImplementation(() => {
      throw stop;
    });
    expect(() => claimHolder(context, 7, new Map())).toThrow(stop);
  } finally {
    spy.mockRestore();
  }
});

describe('claimedMergeRefusal', () => {
  const NOW = '2026-09-03T12:00:00Z';
  const BRANCH = 'fix/late-merge-40';
  const coded = (branch: string) =>
    codedComment(
      'dead-run',
      { branch, sha: 'a'.repeat(40), gated: 'a'.repeat(40), touches: ['code'] },
      'the hand-off',
    );
  // Another host's run: its liveness cannot be read from here, so only its expiry ends its claim.
  const working = (run: string, expires: string) =>
    claimMarker('working', run, '2026-09-03T11:00:00Z', expires, `token-${run}`);
  const EXPIRED = '2026-09-03T11:30:00Z';
  const STANDING = '2026-09-03T12:30:00Z';
  const refusalFor = (comments: Array<[author: string, body: string]>, ours = 'this-run') => {
    const io = new FakeTracker('bot', [fakeIssue(40)]);
    for (const [author, body] of comments) io.comment(40, author, body);
    const tree = readTree({ botLogin: 'bot', log: () => {}, io } as unknown as Context, 40, io);
    return claimedMergeRefusal(tree, BRANCH, 'bot', ours, NOW);
  };

  it("takes the merge when the thread's newest work marker names the branch and no claim stands", () => {
    expect(
      refusalFor([
        ['bot', working('elsewhere-1-1', EXPIRED)],
        ['bot', coded(BRANCH)],
      ]),
    ).toBeNull();
  });

  it("refuses a branch the loop recorded no work on: none, a person's marker, or another branch", () => {
    const none = 'its thread records no work by the loop on fix/late-merge-40';
    expect(refusalFor([['bot', working('elsewhere-1-1', EXPIRED)]])).toBe(none);
    expect(refusalFor([['person', coded(BRANCH)]])).toBe(none);
    expect(refusalFor([['bot', coded('fix/other-words-40')]])).toBe(none);
    // The newest marker is the standing fact: an earlier branch of the same issue is not it.
    expect(
      refusalFor([
        ['bot', coded(BRANCH)],
        ['bot', coded('fix/second-try-40')],
      ]),
    ).toBe(none);
  });

  it('leaves the merge to a run whose claim still stands, and takes it under its own', () => {
    const thread: Array<[string, string]> = [
      ['bot', coded(BRANCH)],
      ['bot', working('elsewhere-1-1', STANDING)],
    ];
    expect(refusalFor(thread)).toBe('the working claim by elsewhere-1-1 stands');
    expect(refusalFor(thread, 'elsewhere-1-1')).toBeNull();
  });
});

it('records dirty and off-head reasons in the work dead letter', () => {
  const io = new FakeTracker('bot', [fakeIssue(2), fakeIssue(3)]);
  const context = { ...ctx(), io, dryRun: false, log: () => {} } as Context;
  const original = Bun.spawnSync;
  const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
    if (args[0] === 'gh') {
      expect(args.slice(0, 3)).toEqual(['gh', 'issue', 'view']);
      return { exitCode: 0, stdout: Buffer.from('OPEN'), stderr: Buffer.from('') };
    }
    return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
  }) as typeof Bun.spawnSync);
  try {
    for (const issue of [2, 3]) {
      const judgement = judgeLane(context, issue, () => head);
      if (judgement.kind !== 'dirty' && judgement.kind !== 'off-head')
        throw new Error('expected held work');
      parkForInspection(context, issue, judgement.reason);
      expect(io.view(issue)?.labels.map((l) => l.name)).toContain('loop/dlq: work');
      expect(io.view(issue)?.comments.at(-1)?.body).toContain(judgement.reason);
    }
  } finally {
    spy.mockRestore();
  }
});

describe("a dead lane's proved answer is believed on the terms runProve believes one", () => {
  const CHECK = 'bun run check';
  const CI = 'bun run ci';
  const laneContext = (io: FakeTracker, ciCommand?: string, logs: string[] = []) =>
    ({
      ...ctx(),
      project: { worktreeRoot: 'wt', repo: 'o/r', checkCommand: CHECK, ciCommand },
      io,
      runId: 'this-run',
      botLogin: 'bot',
      dryRun: false,
      knobs: { maxReviewRounds: 3 },
      log: (m: string) => logs.push(m),
    }) as unknown as Context;
  /** A tracker whose issue carries the coder's announcement, gated at `gated`, unless there is none. */
  const tracker = (issue: number, gated?: string) => {
    const io = new FakeTracker('bot', [fakeIssue(issue)]);
    if (gated !== undefined)
      io.comment(
        issue,
        'bot',
        codedComment(
          'dead-run',
          { branch: `fix/resume-${issue}`, sha: head, gated, touches: ['code'] },
          'the hand-off',
        ),
      );
    return io;
  };
  const leave = (dir: string, issue: number, gateRun?: unknown) =>
    writeFileSync(
      join(dir, PROOF_FILE),
      JSON.stringify({
        issue,
        verdict: 'proved',
        reason: 'proved',
        pr: 9,
        branch: `fix/resume-${issue}`,
        gateRun,
      }),
    );

  it('refuses one with no passing record of the command it owes, and resumes one that has it or owes none', () => {
    const dir = lane(40);
    const fixed = { issue: 40, verdict: 'fixed', reason: 'proved', pr: 9, branch: 'fix/resume-40' };

    // A record owed and absent.
    leave(dir, 40);
    const logs: string[] = [];
    expect(strandedVerdict(laneContext(tracker(40, head), CI, logs), 40, dir)).toBeNull();
    expect(logs.join('\n')).toContain(`the deciding command \`${CI}\``);
    // A record owed and matching, and one that names the command at another commit.
    leave(dir, 40, { command: CI, sha: head, exitCode: 0 });
    expect(strandedVerdict(laneContext(tracker(40, head), CI), 40, dir)).toMatchObject(fixed);
    leave(dir, 40, { command: CI, sha: 'b'.repeat(40), exitCode: 0 });
    expect(strandedVerdict(laneContext(tracker(40, head), CI), 40, dir)).toBeNull();

    // No ciCommand, at the head the announcement says the coder gated: the coder's gate stands.
    leave(dir, 40);
    expect(strandedVerdict(laneContext(tracker(40, head)), 40, dir)).toMatchObject(fixed);
    // The same answer once the head is not the gated one, or nothing says which commit was gated.
    expect(strandedVerdict(laneContext(tracker(40, 'b'.repeat(40))), 40, dir)).toBeNull();
    expect(strandedVerdict(laneContext(tracker(40)), 40, dir)).toBeNull();
    leave(dir, 40, { command: CHECK, sha: head, exitCode: 0 });
    expect(strandedVerdict(laneContext(tracker(40)), 40, dir)).toMatchObject(fixed);
  });

  it('refuses one whose record names no CI environment where one is configured, even at the head the coder gated', () => {
    const dir = lane(48);
    const inCi = (io: FakeTracker) => {
      const context = laneContext(io);
      context.project = { ...context.project, ciEnvironment: { STAGE_LINK: 'test' } };
      return context;
    };
    const record = { command: CHECK, sha: head, exitCode: 0 };
    // The coder's gate ran in the lane's own environment, so it does not stand, and neither does a
    // record of a run there.
    leave(dir, 48);
    expect(strandedVerdict(inCi(tracker(48, head)), 48, dir)).toBeNull();
    leave(dir, 48, record);
    expect(strandedVerdict(inCi(tracker(48, head)), 48, dir)).toBeNull();
    leave(dir, 48, { ...record, environment: ['STAGE_LINK'] });
    expect(strandedVerdict(inCi(tracker(48, head)), 48, dir)).toMatchObject({
      verdict: 'fixed',
      pr: 9,
    });
  });

  it('fails closed when the announcement cannot be read, without throwing out of the walk, and still hears a stop', () => {
    const dir = lane(41);
    const io = tracker(41, head);
    const spy = spyOn(io, 'view').mockImplementation(() => {
      throw new Error('offline');
    });
    try {
      leave(dir, 41);
      expect(strandedVerdict(laneContext(io), 41, dir)).toBeNull();
      leave(dir, 41, { command: CHECK, sha: head, exitCode: 0 });
      expect(strandedVerdict(laneContext(io), 41, dir)).toMatchObject({ verdict: 'fixed' });
      const stop = new RunStopping('stop');
      spy.mockImplementation(() => {
        throw stop;
      });
      expect(() => strandedVerdict(laneContext(io), 41, dir)).toThrow(stop);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the route of an answer that is not proved, and of an older lane's single-worker verdict", () => {
    const dir = lane(42);
    const io = tracker(42);
    const worker = { issue: 42, verdict: 'fixed', reason: 'done', pr: 7, branch: 'fix/resume-42' };
    writeFileSync(join(dir, VERDICT_FILE), JSON.stringify(worker));
    expect(strandedVerdict(laneContext(io, CI), 42, dir)).toEqual(worker as WorkerResult);
    writeFileSync(
      join(dir, PROOF_FILE),
      JSON.stringify({ issue: 42, verdict: 'unprovable', reason: 'no', brief: 'b' }),
    );
    expect(strandedVerdict(laneContext(io, CI), 42, dir)).toBeNull();
  });

  it('parks the refused one as a lane with no usable verdict, and hands the believed one to the resume', () => {
    const original = Bun.spawnSync;
    const gh = () =>
      spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
        if (args[0] !== 'gh') return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
        const pr = args[1] === 'pr' && args[2] === 'view';
        // The walk reads the open pull request list as JSON; no pull request owns these issues.
        const list = args[1] === 'pr' && args[2] === 'list';
        const out = pr ? JSON.stringify({ state: 'OPEN', headRefOid: head }) : list ? '[]' : 'OPEN';
        return { exitCode: 0, stdout: Buffer.from(out), stderr: Buffer.from('') };
      }) as typeof Bun.spawnSync);
    const walk = (issue: number, gateRun?: unknown) => {
      const io = tracker(issue, head);
      const logs: string[] = [];
      leave(lane(issue), issue, gateRun);
      const spy = gh();
      try {
        const found = findStranded(
          laneContext(io, CI, logs),
          [{ number: issue, title: 't', createdAt: '', labels: [] } as Issue],
          [],
        );
        return { found, logs: logs.join('\n'), labels: io.view(issue)?.labels.map((l) => l.name) };
      } finally {
        spy.mockRestore();
      }
    };

    const refused = walk(43);
    expect(refused.found).toEqual([]);
    expect(refused.logs).toContain(`the deciding command \`${CI}\``);
    expect(refused.logs).toContain('no usable verdict');
    expect(refused.labels).toContain('loop/dlq: work');

    const believed = walk(44, { command: CI, sha: head, exitCode: 0 });
    expect(believed.found).toHaveLength(1);
    expect(believed.found[0]?.result).toMatchObject({ issue: 44, verdict: 'fixed', pr: 9 });
    expect(believed.labels).not.toContain('loop/dlq: work');
  });
});

describe('findStranded', () => {
  // The open pull request list is JSON; every other tracker read here answers OPEN.
  const ghReply = (args: string[]) => (args[1] === 'pr' && args[2] === 'list' ? '[]' : 'OPEN');
  const run = (claimed: boolean) => {
    const issue = 20 + Number(claimed);
    const io = new FakeTracker('bot', [fakeIssue(issue)]);
    if (claimed)
      io.comment(
        issue,
        'bot',
        '<!-- carve-claim kind=working run=other-host-5-5 at=2026-09-03T12:00:00Z expires=2999-01-01T00:00:00Z -->',
      );
    const logs: string[] = [];
    const context = {
      ...ctx(),
      io,
      runId: 'this-run',
      botLogin: 'bot',
      dryRun: false,
      knobs: { maxReviewRounds: 3 },
      log: (m: string) => logs.push(m),
    } as unknown as Context;
    lane(issue);
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from(ghReply(args)), stderr: Buffer.from('') };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      const found = findStranded(
        context,
        [{ number: issue, title: 't', createdAt: '', labels: [] } as Issue],
        [],
      );
      return { found, logs, labels: io.view(issue)?.labels.map((l) => l.name) ?? [] };
    } finally {
      spy.mockRestore();
    }
  };

  it('leaves a lane without a verdict to the live run that claims it', () => {
    const { found, logs, labels } = run(true);
    expect(found).toEqual([]);
    expect(labels).not.toContain('loop/dlq: work');
    expect(logs.join('\n')).toContain('claimed by other-host-5-5');
  });

  it('still parks an unclaimed lane without a verdict for a person', () => {
    const { found, labels } = run(false);
    expect(found).toEqual([]);
    expect(labels).toContain('loop/dlq: work');
  });

  const ghOpen = (
    also?: (args: string[]) => { exitCode: number; stdout: Buffer; stderr: Buffer } | null,
  ) => {
    const original = Bun.spawnSync;
    return spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      const answer = also?.(args);
      if (answer) return answer;
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from(ghReply(args)), stderr: Buffer.from('') };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
  };
  const strandedContext = (io: FakeTracker, logs: string[] = []) =>
    ({
      ...ctx(),
      io,
      runId: 'this-run',
      botLogin: 'bot',
      dryRun: false,
      knobs: { maxReviewRounds: 3 },
      log: (m: string) => logs.push(m),
      step: () => {},
    }) as unknown as Context;
  const issueOf = (n: number) => ({ number: n, title: 't', createdAt: '', labels: [] }) as Issue;

  it('parks a lane listed twice once: two registrations resolving to one directory are one lane', () => {
    const io = new FakeTracker('bot', [fakeIssue(26)]);
    const dir = lane(26);
    const original = Bun.spawnSync;
    const spy = ghOpen((args) => {
      if (args[0] !== 'git' || args[1] !== 'worktree' || args[2] !== 'list') return null;
      const real = original(args, { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
      const listed = real.stdout.toString().trim();
      const block = listed.split('\n\n').find((b) => b.startsWith(`worktree ${dir}`)) ?? '';
      return {
        exitCode: 0,
        stdout: Buffer.from(`${listed}\n\n${block}\n`),
        stderr: Buffer.from(''),
      };
    });
    try {
      findStranded(strandedContext(io), [issueOf(26)], []);
    } finally {
      spy.mockRestore();
    }
    expect(io.view(26)?.comments.length).toBe(1);
  });

  it('neither resumes nor parks a lane whose directory is gone', () => {
    const io = new FakeTracker('bot', [fakeIssue(27)]);
    rmSync(lane(27), { recursive: true, force: true });
    const spy = ghOpen();
    try {
      expect(findStranded(strandedContext(io), [issueOf(27)], [])).toEqual([]);
    } finally {
      spy.mockRestore();
    }
    expect(io.view(27)?.labels.map((l) => l.name) ?? []).not.toContain('loop/dlq: work');
  });

  it('reads protection again when it comes to resume a lane, and claims nothing for one locked since', async () => {
    const io = new FakeTracker('bot', [fakeIssue(28)]);
    const dir = lane(28);
    git(repo, 'worktree', 'lock', dir);
    const logs: string[] = [];
    const result = {
      issue: 28,
      verdict: 'fixed',
      reason: 'done',
      pr: 1,
      branch: 'fix/resume-28',
    } as WorkerResult;
    try {
      await resumeStranded(
        strandedContext(io, logs),
        [{ issue: issueOf(28), cwd: dir, result }],
        1,
        3,
      );
    } finally {
      git(repo, 'worktree', 'unlock', dir);
    }
    expect(logs.join('\n')).toContain('not resuming: its lane is gone, locked');
    expect(io.view(28)?.comments.length ?? 0).toBe(0);
  });

  it('claims nothing to resume a lane whose directory has gone since discovery', async () => {
    const io = new FakeTracker('bot', [fakeIssue(29)]);
    const dir = lane(29);
    rmSync(dir, { recursive: true, force: true });
    const logs: string[] = [];
    const result = {
      issue: 29,
      verdict: 'fixed',
      reason: 'done',
      pr: 1,
      branch: 'fix/resume-29',
    } as WorkerResult;
    await resumeStranded(
      strandedContext(io, logs),
      [{ issue: issueOf(29), cwd: dir, result }],
      1,
      3,
    );
    expect(logs.join('\n')).toContain('not resuming: its lane is gone');
    expect(io.view(29)?.comments.length ?? 0).toBe(0);
  });

  it('neither resumes nor parks a lane git has locked: a person holds it', () => {
    const io = new FakeTracker('bot', [fakeIssue(23)]);
    const context = {
      ...ctx(),
      io,
      runId: 'this-run',
      botLogin: 'bot',
      dryRun: false,
      knobs: { maxReviewRounds: 3 },
      log: () => {},
    } as unknown as Context;
    lane(23);
    const dir = join(repo, 'wt', 'issue-23');
    git(repo, 'worktree', 'lock', dir);
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from(ghReply(args)), stderr: Buffer.from('') };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      expect(
        findStranded(context, [{ number: 23, title: 't', createdAt: '', labels: [] } as Issue], []),
      ).toEqual([]);
      expect(io.view(23)?.labels.map((l) => l.name) ?? []).not.toContain('loop/dlq: work');
    } finally {
      spy.mockRestore();
      git(repo, 'worktree', 'unlock', dir);
    }
  });
});

describe('findStranded', () => {
  let nextIssue = 100;
  function setup(usable = false) {
    const number = nextIssue++;
    const dir = lane(number);
    git(dir, 'push', '-q', 'origin', 'HEAD');
    if (usable)
      writeFileSync(
        join(dir, VERDICT_FILE),
        JSON.stringify({ issue: number, verdict: 'fixed', pr: number + 1000, reason: 'done' }),
      );
    const io = new FakeTracker('bot', [fakeIssue(number)]);
    const logs: string[] = [];
    const context = {
      ...ctx(),
      io,
      runId: 'this-run',
      botLogin: 'bot',
      knobs: { ...PIPELINE_DEFAULTS, maxReviewRounds: 3 },
      log: (s: string) => logs.push(s),
    } as Context;
    const issue = {
      number,
      labels: [],
      title: 'issue',
      body: '',
      createdAt: '2026-09-01T00:00:00Z',
    } as Issue;
    return { number, dir, io, logs, context, issue };
  }
  function reads<T>(run: () => T, reply: (args: string[]) => unknown) {
    const before = git(repo, 'ls-remote', 'origin');
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] !== 'gh') return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
      const value = args[1] === 'issue' ? 'OPEN' : reply(args);
      return {
        exitCode: 0,
        stdout: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)),
        stderr: Buffer.from(''),
      };
    }) as typeof Bun.spawnSync);
    try {
      return run();
    } finally {
      spy.mockRestore();
      expect(git(repo, 'ls-remote', 'origin')).toBe(before);
    }
  }
  const pull = (number: number, oid = head) => ({
    body: `Fixes #${number}`,
    title: '',
    headRefName: 'fix/work',
    headRefOid: oid,
  });
  function parked(s: ReturnType<typeof setup>, reason: string) {
    expect(s.io.view(s.number)?.labels.map((l) => l.name)).toContain('loop/dlq: work');
    expect(s.io.view(s.number)?.comments.at(-1)?.body).toContain(reason);
  }

  for (const usable of [false, true]) {
    for (const dirty of [false, true]) {
      for (const offHead of [false, true]) {
        it(`judges usable=${usable}, dirty=${dirty}, offHead=${offHead} without pushing`, () => {
          const s = setup(usable);
          if (offHead) {
            writeFileSync(join(s.dir, 'revision.txt'), 'revision');
            git(s.dir, 'add', 'revision.txt');
            git(s.dir, 'commit', '-q', '-m', 'revision');
          }
          const localHead = git(s.dir, 'rev-parse', 'HEAD');
          if (dirty) writeFileSync(join(s.dir, 'unfinished.txt'), 'work');
          let calls = 0;
          const found = reads(
            () => findStranded(s.context, [s.issue], []),
            () => {
              calls++;
              return usable ? { state: 'OPEN', headRefOid: head } : [pull(s.number)];
            },
          );
          if (usable && !offHead) {
            expect(found.map((f) => f.issue.number)).toEqual([s.number]);
            expect(s.io.writes).toEqual([]);
          } else {
            expect(found).toEqual([]);
            if (dirty && !usable) parked(s, 'unfinished.txt');
            else if (offHead) {
              parked(s, localHead);
              parked(s, head);
            } else
              parked(
                s,
                `An earlier run died with this issue's lane at ${s.dir} and left no usable verdict. A person inspects the lane and the pull request, if any.`,
              );
          }
          expect(calls).toBe(dirty && !usable ? 0 : 1);
        });
      }
    }

    for (const dirty of usable ? [false, true] : [false]) {
      it(`isolates failed reads and retries next walk, usable=${usable}, dirty=${dirty}`, () => {
        const s = setup(usable);
        const next = setup(true);
        s.io.issues.set(next.number, fakeIssue(next.number));
        if (dirty) writeFileSync(join(s.dir, 'unfinished.txt'), 'work');
        let attempts = 0;
        reads(
          () => {
            expect(
              findStranded(s.context, [s.issue, next.issue], []).map((f) => f.issue.number),
            ).toEqual([next.number]);
            expect(s.io.writes).toEqual([]);
            expect(findStranded(s.context, [s.issue], [])).toEqual([]);
            expect(attempts).toBe(2);
          },
          (args) => {
            if (args[2] === 'view' && args[3] === String(next.number + 1000))
              return { state: 'OPEN', headRefOid: head };
            attempts++;
            throw new Error('tracker offline');
          },
        );
        expect(s.logs.join('\n')).toContain('tracker offline');
      });
    }

    it(`isolates a failed dead-letter write, usable=${usable}`, () => {
      const s = setup(usable);
      const next = setup(true);
      s.io.issues.set(next.number, fakeIssue(next.number));
      s.io.throwOn = /./;
      reads(
        () => {
          expect(
            findStranded(s.context, [s.issue, next.issue], []).map((f) => f.issue.number),
          ).toEqual([next.number]);
          expect(s.logs.join('\n')).toContain('could not record the dead letter');
          expect(findStranded(s.context, [s.issue], [])).toEqual([]);
          parked(s, head);
        },
        (args) =>
          args[2] === 'list'
            ? [pull(s.number, 'other-head')]
            : {
                state: 'OPEN',
                headRefOid: args[3] === String(next.number + 1000) ? head : 'other-head',
              },
      );
    });

    for (const claim of ['live', 'unreadable', 'stop']) {
      it(`leaves a ${claim} claim untouched, usable=${usable}`, () => {
        const s = setup(usable);
        if (!usable) writeFileSync(join(s.dir, 'unfinished.txt'), 'work');
        let prReads = 0;
        if (claim === 'live')
          s.io.comment(
            s.number,
            'bot',
            '<!-- carve-claim kind=working run=other-run at=2026-09-03T12:00:00Z expires=2999-01-01T00:00:00Z -->',
          );
        const prior = s.io.writes.length;
        const stop = new RunStopping('stop');
        const view =
          claim === 'live'
            ? null
            : spyOn(s.io, 'view').mockImplementation(() => {
                throw claim === 'stop' ? stop : new Error('claim offline');
              });
        try {
          reads(
            () => {
              if (claim === 'stop')
                expect(() => findStranded(s.context, [s.issue], [])).toThrow(stop);
              else {
                const found = findStranded(s.context, [s.issue], []);
                expect(prReads).toBe(0);
                expect(found).toEqual([]);
              }
              expect(prReads).toBe(0);
              expect(s.io.writes.length).toBe(prior);
            },
            () => {
              prReads++;
              return usable ? { state: 'OPEN', headRefOid: head } : [pull(s.number)];
            },
          );
        } finally {
          view?.mockRestore();
        }
      });
    }

    for (const dirty of usable ? [false, true] : [false]) {
      it(`propagates a stopped PR read, usable=${usable}, dirty=${dirty}`, () => {
        const s = setup(usable);
        if (dirty) writeFileSync(join(s.dir, 'unfinished.txt'), 'work');
        const stop = new RunStopping('stop');
        reads(
          () => {
            expect(() => findStranded(s.context, [s.issue], [])).toThrow(stop);
            expect(s.io.writes).toEqual([]);
          },
          () => {
            throw stop;
          },
        );
      });
    }
  }

  it('lists once per walk and picks the first owning PR, ignoring passing mentions', () => {
    const s = setup();
    const next = setup();
    s.io.issues.set(next.number, fakeIssue(next.number));
    let calls = 0;
    reads(
      () => {
        expect(findStranded(s.context, [s.issue, next.issue], [])).toEqual([]);
        expect(calls).toBe(1);
        parked(s, 'left no usable verdict');
      },
      () => {
        calls++;
        return [
          { ...pull(s.number, 'wrong'), body: `mentions #${s.number}` },
          pull(s.number),
          pull(s.number, 'older-head'),
          pull(next.number),
        ];
      },
    );
  });

  it('caches a failed list only for this walk', () => {
    const s = setup();
    const next = setup();
    s.io.issues.set(next.number, fakeIssue(next.number));
    let calls = 0;
    reads(
      () => {
        for (let i = 0; i < 2; i++)
          expect(findStranded(s.context, [s.issue, next.issue], [])).toEqual([]);
        expect(calls).toBe(2);
        expect(s.io.writes).toEqual([]);
      },
      () => {
        calls++;
        throw new Error('offline');
      },
    );
  });

  it('keeps the old park for no PR and leaves a listed lane whose directory is gone alone', () => {
    for (const missing of [false, true]) {
      const s = setup();
      let calls = 0;
      if (missing) rmSync(s.dir, { recursive: true });
      reads(
        () => {
          expect(findStranded(s.context, [s.issue], [])).toEqual([]);
          if (missing) expect(s.io.writes).toEqual([]);
          else parked(s, 'left no usable verdict');
        },
        () => {
          calls++;
          if (missing) throw new Error('must not read');
          return [];
        },
      );
      expect(calls).toBe(missing ? 0 : 1);
    }
  });

  for (const offHead of [false, true]) {
    it(`propagates a stop during the park's issue read and writes no dead letter, offHead=${offHead}`, () => {
      const s = setup();
      if (offHead) {
        writeFileSync(join(s.dir, 'revision.txt'), 'revision');
        git(s.dir, 'add', 'revision.txt');
        git(s.dir, 'commit', '-q', '-m', 'revision');
      } else writeFileSync(join(s.dir, 'unfinished.txt'), 'work');
      const stop = new RunStopping('stop');
      let parkReads = 0;
      const original = Bun.spawnSync;
      const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
        if (args[0] !== 'gh') return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
        if (args[1] === 'issue' && args.includes('state,labels')) {
          parkReads++;
          throw stop;
        }
        const value = args[1] === 'issue' ? 'OPEN' : [pull(s.number)];
        return {
          exitCode: 0,
          stdout: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)),
          stderr: Buffer.from(''),
        };
      }) as typeof Bun.spawnSync);
      try {
        expect(() => findStranded(s.context, [s.issue], [])).toThrow(stop);
      } finally {
        spy.mockRestore();
      }
      expect(parkReads).toBe(1);
      expect(s.io.writes).toEqual([]);
    });
  }

  it('leaves a mismatched verdict and a closed PR alone', () => {
    const s = setup(true);
    writeFileSync(
      join(s.dir, VERDICT_FILE),
      JSON.stringify({ issue: -1, verdict: 'fixed', pr: 1 }),
    );
    reads(
      () => {
        expect(findStranded(s.context, [s.issue], [])).toEqual([]);
        expect(s.logs.join('\n')).toContain('stranded verdict names issue -1');
        expect(s.io.writes).toEqual([]);
      },
      () => {
        throw new Error('must not read');
      },
    );
    for (const dirty of [false, true]) {
      const closed = setup(true);
      if (dirty) writeFileSync(join(closed.dir, 'unfinished.txt'), 'work');
      reads(
        () => {
          expect(findStranded(closed.context, [closed.issue], [])).toEqual([]);
          expect(closed.io.writes).toEqual([]);
        },
        () => ({ state: 'CLOSED', headRefOid: 'old-head' }),
      );
    }
  });
});
