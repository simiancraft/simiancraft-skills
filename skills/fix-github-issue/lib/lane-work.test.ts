import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { claim } from '../../carve-github-issue/lib/claims.ts';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import type { ProjectConfig } from './config.ts';
import type { Context } from './context.ts';
import { keepUncommittedWork, resetLane, updateFromBase, worktreeAtPullRequest } from './lane.ts';
import { preserveLaneWork, retireLane } from './pipeline.ts';
import { reconcile } from './resume.ts';

/** A real remote, a real lane: what a failed attempt leaves behind is only interesting on disk. */
let scratch: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'lane-work-'));
  repo = join(scratch, 'repo');
  git(scratch, 'init', '-q', '--bare', '-b', 'main', join(scratch, 'origin.git'));
  git(scratch, 'clone', '-q', join(scratch, 'origin.git'), repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PROJECT = { remote: 'origin', baseBranch: 'main', worktreeRoot: 'wt' } as ProjectConfig;
const say = (lines: string[]) => (m: string) => lines.push(m);
const ctxFor = (lines: string[]) =>
  ({
    project: PROJECT,
    repoRoot: repo,
    // Retirement and a redrive's replacement of a leftover lane lock the lane under the run's name.
    runId: 'this-run',
    dryRun: false,
    log: (m: string) => lines.push(m),
  }) as unknown as Context;

/** A lane as the pipeline makes one, at `<worktreeRoot>/issue-<n>`. */
function lane(issue: number, commit: boolean, branch = `fix/work-${issue}`) {
  const dir = join(repo, 'wt', `issue-${issue}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(repo, 'wt'), { recursive: true });
  git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
  if (commit) {
    git(dir, 'switch', '-q', '-c', branch);
    writeFileSync(join(dir, `work-${issue}.txt`), 'a finished change\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', `fix: the change for ${issue}`);
  }
  return dir;
}

const onRemote = (branch: string) =>
  git(repo, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`) !== '';

describe('what a finished lane leaves behind', () => {
  it('keeps a lane holding uncommitted edits: a forced removal would delete the only copy', () => {
    const lines: string[] = [];
    const dir = lane(70, false);
    writeFileSync(join(dir, 'half-done.txt'), 'edits nobody committed\n');
    retireLane(ctxFor(lines), 70, (m) => lines.push(m));
    expect(existsSync(join(dir, 'half-done.txt'))).toBe(true);
    expect(
      lines.some((l) =>
        /keeping the lane: it holds uncommitted changes \(half-done\.txt\)/.test(l),
      ),
    ).toBe(true);
  });

  it('pushes commits that are on no remote, so a failed attempt does not throw its work away', () => {
    const lines: string[] = [];
    const dir = lane(71, true);
    expect(onRemote('fix/work-71')).toBe(false);
    expect(preserveLaneWork(ctxFor(lines), 71, (m) => lines.push(m))).toBe(true);
    expect(onRemote('fix/work-71')).toBe(true);
    expect(git(repo, 'rev-parse', 'origin/fix/work-71')).toBe(git(dir, 'rev-parse', 'HEAD'));
    expect(lines.some((l) => /pushed fix\/work-71/.test(l))).toBe(true);
  });

  it('pushes nothing for a lane that only ever read: no branch, nothing of its own', () => {
    const lines: string[] = [];
    lane(72, false);
    expect(preserveLaneWork(ctxFor(lines), 72, (m) => lines.push(m))).toBe(true);
    expect(lines.filter((l) => /pushed/.test(l))).toEqual([]);
  });

  it('pushes nothing when the remote already has the work, and lets the lane go', () => {
    const lines: string[] = [];
    const dir = lane(73, true);
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/fix/work-73');
    git(dir, 'fetch', '-q', 'origin');
    expect(preserveLaneWork(ctxFor(lines), 73, (m) => lines.push(m))).toBe(true);
    expect(lines.filter((l) => /pushed/.test(l))).toEqual([]);
  });

  it('keeps the lane when the work cannot be pushed: removing it would be the irreversible act', () => {
    const lines: string[] = [];
    const dir = lane(74, true);
    // The remote refuses this branch, as a protection rule or a lost credential would.
    writeFileSync(
      join(scratch, 'origin.git', 'hooks', 'pre-receive'),
      '#!/bin/sh\necho "refused by the remote" >&2\nexit 1\n',
    );
    Bun.spawnSync(['chmod', '+x', join(scratch, 'origin.git', 'hooks', 'pre-receive')]);
    expect(preserveLaneWork(ctxFor(lines), 74, (m) => lines.push(m))).toBe(false);
    expect(lines.some((l) => /keeping the lane/.test(l))).toBe(true);
    expect(git(dir, 'rev-parse', 'HEAD')).not.toBe('');
    rmSync(join(scratch, 'origin.git', 'hooks', 'pre-receive'));
  });

  it("keeps the lane, and pushes nothing, when its commits sit on a branch that is not this issue's", () => {
    const lines: string[] = [];
    lane(76, true, 'fix/someone-elses-99');
    expect(preserveLaneWork(ctxFor(lines), 76, (m) => lines.push(m))).toBe(false);
    expect(onRemote('fix/someone-elses-99')).toBe(false);
    expect(lines.some((l) => /not this issue's branch/.test(l))).toBe(true);
  });

  it('never publishes the base branch from a cleanup step', () => {
    const lines: string[] = [];
    const dir = lane(77, false);
    git(dir, 'switch', '-q', '--ignore-other-worktrees', 'main');
    writeFileSync(join(dir, 'sneaky.txt'), 'never reviewed\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: straight onto the base');
    const before = git(repo, 'rev-parse', 'origin/main');
    expect(preserveLaneWork(ctxFor(lines), 77, (m) => lines.push(m))).toBe(false);
    expect(git(repo, 'rev-parse', 'origin/main')).toBe(before);
  });

  it('keeps a detached lane that committed before it made a branch: nothing else has that work', () => {
    const lines: string[] = [];
    const dir = lane(78, false);
    writeFileSync(join(dir, 'detached.txt'), 'committed before branching\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: before the branch');
    const head = git(dir, 'rev-parse', 'HEAD');
    expect(preserveLaneWork(ctxFor(lines), 78, (m) => lines.push(m))).toBe(false);
    // Saved under a ref the whole repository shares, so the work survives even the lane being
    // removed later, by this run's cleanup or by the next run's reconcile.
    const rescues = () =>
      git(repo, 'for-each-ref', '--format=%(objectname)', 'refs/loop/rescued/issue-78/')
        .split('\n')
        .filter(Boolean);
    expect(rescues()).toEqual([head]);
    git(repo, 'worktree', 'remove', '--force', dir);
    expect(rescues()).toEqual([head]);
    expect(lines.some((l) => /saved its detached commits/.test(l))).toBe(true);

    // A second attempt on the same issue, its own unrelated history: it takes no name the first one holds.
    const again = lane(78, false);
    writeFileSync(join(again, 'second-try.txt'), 'another attempt\n');
    git(again, 'add', '.');
    git(again, 'commit', '-q', '-m', 'fix: the second attempt');
    const second = git(again, 'rev-parse', 'HEAD');
    expect(preserveLaneWork(ctxFor(lines), 78, (m) => lines.push(m))).toBe(false);
    git(repo, 'worktree', 'remove', '--force', again);
    expect(rescues().sort()).toEqual([head, second].sort());
  });

  it('says a lane that is already gone holds nothing', () => {
    expect(preserveLaneWork(ctxFor([]), 75, () => {})).toBe(true);
  });

  it('retires a lane by keeping its work first: a hand-off removes nothing it cannot replace', () => {
    const lines: string[] = [];
    const dir = lane(79, false);
    writeFileSync(join(dir, 'handed-off.txt'), 'committed, then needs-human\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: before asking for a person');
    const head = git(dir, 'rev-parse', 'HEAD');
    retireLane(ctxFor(lines), 79, say(lines));
    // The lane stayed, and the commits are referenced whatever happens to it next.
    expect(existsSync(dir)).toBe(true);
    expect(git(repo, 'for-each-ref', '--format=%(objectname)', 'refs/loop/rescued/issue-79/')).toBe(
      head,
    );
  });

  it('retires a lane git has locked by keeping it, and publishes nothing from it', () => {
    const dir = lane(89, true);
    git(repo, 'worktree', 'lock', dir);
    try {
      const lines: string[] = [];
      retireLane(ctxFor(lines), 89, say(lines));
      expect(onRemote('fix/work-89')).toBe(false);
      expect(existsSync(dir)).toBe(true);
    } finally {
      git(repo, 'worktree', 'unlock', dir);
    }
  });

  it('neither resets nor catches up a lane git has locked since it was acquired', () => {
    const dir = lane(95, true);
    git(repo, 'worktree', 'lock', dir);
    try {
      const head = git(dir, 'rev-parse', 'HEAD');
      expect(() => resetLane(ctxFor([]), 95, dir)).toThrow('refusing to reset');
      expect(() => updateFromBase(ctxFor([]), dir)).toThrow(
        'will not merge the base into or push from',
      );
      expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
      expect(onRemote('fix/work-95')).toBe(false);
    } finally {
      git(repo, 'worktree', 'unlock', dir);
    }
  });

  it('retires a lane that holds nothing by simply removing it', () => {
    const lines: string[] = [];
    const dir = lane(80, false);
    retireLane(ctxFor(lines), 80, say(lines));
    expect(existsSync(dir)).toBe(false);
  });
});

describe('reconcile at a loop start', () => {
  const ctxWith = (io: FakeTracker, runId: string) =>
    ({
      project: { ...PROJECT, repo: 'o/r' },
      repoRoot: repo,
      dryRun: false,
      dryRunLog: [],
      botLogin: 'loop-bot',
      runId,
      io,
      log: () => {},
    }) as unknown as Context;

  it('leaves a lane alone while another live run claims its issue, as a hand-run fix does', async () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(81)]);
    const dir = lane(81, false);
    // The hand-run fix: same host, a live pid (this one), a different run.
    const handRun = ctxWith(io, `${hostname()}-${process.pid}-1`);
    const held = await claim(handRun, io, 81, 'working');
    expect(held).not.toBe('busy');
    reconcile(ctxWith(io, `${hostname()}-${process.pid}-2`), new Set());
    expect(existsSync(dir)).toBe(true);
    if (held !== 'busy') held.release();
  });

  it("reads the issue's open pull request before inspecting its lane at all", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(96)]);
    const dir = lane(96, false);
    git(repo, 'worktree', 'lock', dir);
    const logs: string[] = [];
    try {
      reconcile(
        {
          ...ctxWith(io, `${hostname()}-${process.pid}-19`),
          log: (m: string) => logs.push(m),
        } as Context,
        new Set([96]),
      );
      expect(logs.join('\n')).toContain('#96 has an open pull request');
      expect(logs.join('\n')).not.toContain('git has it locked');
    } finally {
      git(repo, 'worktree', 'unlock', dir);
    }
  });

  it('retires a clean unclaimed lane only within the run scope', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(82)]);
    const dir = lane(82, false);
    const ctx = ctxWith(io, `${hostname()}-${process.pid}-3`);
    reconcile(ctx, new Set(), new Set([81]));
    expect(existsSync(dir)).toBe(true);
    reconcile(ctx, new Set());
    expect(existsSync(dir)).toBe(false);
  });

  it('neither pushes from nor removes a primary lane git has locked', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(88)]);
    const dir = lane(88, true);
    git(repo, 'worktree', 'lock', dir);
    try {
      reconcile(ctxWith(io, `${hostname()}-${process.pid}-6`), new Set());
      expect(onRemote('fix/work-88')).toBe(false);
      expect(existsSync(dir)).toBe(true);
    } finally {
      git(repo, 'worktree', 'unlock', dir);
    }
  });

  it('touches no lane whose name is not issue-<n> written canonically, directly under the root', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(91), fakeIssue(92)]);
    const odd = ['old-issue-91', 'issue-092'].map((name) => join(repo, 'wt', name));
    for (const dir of odd) git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    reconcile(ctxWith(io, `${hostname()}-${process.pid}-7`), new Set());
    for (const dir of odd) expect(existsSync(dir)).toBe(true);
  });

  it('does not judge a scratch sibling through a parent lane git has locked', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(94)]);
    const parent = lane(94, false);
    writeFileSync(join(parent, 'uncommitted.txt'), 'a person is mid-edit\n');
    git(repo, 'worktree', 'lock', parent);
    const sibling = join(repo, 'wt', 'issue-94-before');
    git(repo, 'worktree', 'add', '-q', '--detach', sibling, 'origin/main');
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from('OPEN'), stderr: Buffer.from('') };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      reconcile(ctxWith(io, `${hostname()}-${process.pid}-8`), new Set());
      expect(io.view(94)?.labels.map((l) => l.name) ?? []).not.toContain('loop/dlq: work');
      expect(existsSync(join(parent, 'uncommitted.txt'))).toBe(true);
    } finally {
      spy.mockRestore();
      git(repo, 'worktree', 'unlock', parent);
    }
  });

  it('counts every lane it clears, a primary and the scratch sibling retiring it takes along', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(99)]);
    lane(99, false);
    git(
      repo,
      'worktree',
      'add',
      '-q',
      '--detach',
      join(repo, 'wt', 'issue-99-before'),
      'origin/main',
    );
    const logs: string[] = [];
    reconcile(
      {
        ...ctxWith(io, `${hostname()}-${process.pid}-10`),
        log: (m: string) => logs.push(m),
      } as Context,
      new Set(),
    );
    expect(logs.join('\n')).toContain('cleared 2 abandoned worktree(s)');
  });

  it('does not count a scratch sibling git refused to remove as cleared', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(98)]);
    const sibling = join(repo, 'wt', 'issue-98-before');
    git(repo, 'worktree', 'add', '-q', '--detach', sibling, 'origin/main');
    const logs: string[] = [];
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'git' && args[1] === 'worktree' && args[2] === 'remove')
        return { exitCode: 128, stdout: Buffer.from(''), stderr: Buffer.from('fatal: refused') };
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from('OPEN'), stderr: Buffer.from('') };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      reconcile(
        {
          ...ctxWith(io, `${hostname()}-${process.pid}-9`),
          log: (m: string) => logs.push(m),
        } as Context,
        new Set(),
      );
    } finally {
      spy.mockRestore();
    }
    expect(logs.join('\n')).toContain('removing abandoned scratch worktree');
    expect(existsSync(sibling)).toBe(true);
    expect(logs.join('\n')).not.toContain('cleared');
  });

  it('never takes the main checkout for a lane, even named like one under a worktree root of ..', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(86)]);
    const main = join(repo, '..', 'issue-86-review-clone');
    git(repo, 'clone', '-q', git(repo, 'remote', 'get-url', 'origin'), main);
    const ctx = {
      ...ctxWith(io, `${hostname()}-${process.pid}-5`),
      repoRoot: main,
      project: { ...PROJECT, repo: 'o/r', worktreeRoot: '..' },
    } as unknown as Context;
    reconcile(ctx, new Set());
    expect(existsSync(join(main, '.git'))).toBe(true);
  });

  it("leaves a scratch sibling git has locked, or one git cannot vouch is this repository's worktree", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(83), fakeIssue(84), fakeIssue(85)]);
    const locked = join(repo, 'wt', 'issue-83-before');
    git(repo, 'worktree', 'add', '-q', '--detach', locked, 'origin/main');
    git(repo, 'worktree', 'lock', locked);
    const foreign = join(repo, 'wt', 'issue-84-before');
    git(repo, 'worktree', 'add', '-q', '--detach', foreign, 'origin/main');
    rmSync(foreign, { recursive: true, force: true });
    mkdirSync(foreign);
    git(foreign, 'init', '-q', '-b', 'main');
    git(foreign, 'commit', '-q', '--allow-empty', '-m', 'someone else');
    // A bare repository has no top level, so git cannot vouch for it either way: it stays.
    const bare = join(repo, 'wt', 'issue-85-before');
    git(repo, 'worktree', 'add', '-q', '--detach', bare, 'origin/main');
    rmSync(bare, { recursive: true, force: true });
    mkdirSync(bare);
    git(bare, 'init', '-q', '--bare');
    reconcile(ctxWith(io, `${hostname()}-${process.pid}-4`), new Set());
    expect(existsSync(locked)).toBe(true);
    expect(existsSync(join(foreign, '.git'))).toBe(true);
    expect(existsSync(join(bare, 'HEAD'))).toBe(true);
    git(repo, 'worktree', 'unlock', locked);
  });

  it('keeps a locked scratch sibling, and a bare repository put at a registered scratch path, rather than deleting what git would not remove', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(86), fakeIssue(87)]);
    const locked = join(repo, 'wt', 'issue-86-before');
    git(repo, 'worktree', 'add', '-q', '--detach', locked, 'origin/main');
    git(repo, 'worktree', 'lock', locked);
    const bare = join(repo, 'wt', 'issue-87-before');
    git(repo, 'worktree', 'add', '-q', '--detach', bare, 'origin/main');
    rmSync(bare, { recursive: true, force: true });
    git(scratch, 'init', '-q', '--bare', bare);
    reconcile(ctxWith(io, `${hostname()}-${process.pid}-11`), new Set());
    expect(existsSync(join(locked, 'a.txt'))).toBe(true);
    expect(existsSync(join(bare, 'HEAD'))).toBe(true);
    git(repo, 'worktree', 'unlock', locked);
  });

  it('retires no lane through a registration whose path a person moved and left a link at', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(121), fakeIssue(122)]);
    const registered = lane(121, false);
    const moved = join(repo, 'wt', 'issue-122');
    writeFileSync(
      join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'),
      'draft-121.txt\n',
      { flag: 'a' },
    );
    writeFileSync(join(registered, 'draft-121.txt'), 'ignored, and only here\n');
    renameSync(registered, moved);
    symlinkSync(moved, registered);
    try {
      // #121's pull request is open; the directory its registration now resolves to is named for #122.
      reconcile(ctxWith(io, `${hostname()}-${process.pid}-12`), new Set([121]));
      expect(existsSync(join(moved, 'draft-121.txt'))).toBe(true);
    } finally {
      rmSync(registered, { force: true });
      if (existsSync(moved)) renameSync(moved, registered);
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', registered], { cwd: repo });
      rmSync(registered, { recursive: true, force: true });
      rmSync(moved, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('retires no lane moved by hand and linked from its old path when git stores relative paths, which it lists resolved', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(126), fakeIssue(127)]);
    git(repo, 'config', 'worktree.useRelativePaths', 'true');
    const registered = join(repo, 'wt', 'issue-126');
    const moved = join(repo, 'wt', 'issue-127');
    try {
      lane(126, false);
      writeFileSync(
        join(
          git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
          'info',
          'exclude',
        ),
        'draft-126.txt\n',
        { flag: 'a' },
      );
      writeFileSync(join(registered, 'draft-126.txt'), 'ignored, and only here\n');
      renameSync(registered, moved);
      symlinkSync(moved, registered);
      reconcile(ctxWith(io, `${hostname()}-${process.pid}-15`), new Set([126]));
      expect(existsSync(join(moved, 'draft-126.txt'))).toBe(true);
    } finally {
      Bun.spawnSync(['git', 'config', '--unset', 'worktree.useRelativePaths'], { cwd: repo });
      rmSync(registered, { force: true });
      if (existsSync(moved)) renameSync(moved, registered);
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', registered], { cwd: repo });
      rmSync(registered, { recursive: true, force: true });
      rmSync(moved, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('retires no such lane under a worktree root reached through a link, either', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(128), fakeIssue(129)]);
    const real = join(scratch, 'real-lanes-128');
    const linked = join(scratch, 'linked-lanes-128');
    const registered = join(real, 'issue-128');
    const moved = join(real, 'issue-129');
    git(repo, 'config', 'worktree.useRelativePaths', 'true');
    try {
      mkdirSync(real, { recursive: true });
      symlinkSync(real, linked);
      git(repo, 'worktree', 'add', '-q', '--detach', join(linked, 'issue-128'), 'origin/main');
      writeFileSync(
        join(
          git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
          'info',
          'exclude',
        ),
        'draft-128.txt\n',
        { flag: 'a' },
      );
      writeFileSync(join(registered, 'draft-128.txt'), 'ignored, and only here\n');
      renameSync(registered, moved);
      symlinkSync(moved, registered);
      const ctx = {
        ...ctxWith(io, `${hostname()}-${process.pid}-16`),
        project: { ...PROJECT, repo: 'o/r', worktreeRoot: '../linked-lanes-128' },
      } as unknown as Context;
      reconcile(ctx, new Set([128]));
      expect(existsSync(join(moved, 'draft-128.txt'))).toBe(true);
    } finally {
      Bun.spawnSync(['git', 'config', '--unset', 'worktree.useRelativePaths'], { cwd: repo });
      rmSync(registered, { force: true });
      if (existsSync(moved)) renameSync(moved, registered);
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', registered], { cwd: repo });
      rmSync(linked, { force: true });
      rmSync(real, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it("retires an issue's primary lane without sweeping a lane reconcile does not take for the issue's", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(123)]);
    const primary = lane(123, false);
    const odd = join(repo, 'wt', 'old-issue-123');
    git(repo, 'worktree', 'add', '-q', '--detach', odd, 'origin/main');
    writeFileSync(join(odd, 'notes.txt'), 'uncommitted, and only here\n');
    try {
      reconcile(ctxWith(io, `${hostname()}-${process.pid}-13`), new Set());
      expect(existsSync(primary)).toBe(false);
      expect(existsSync(join(odd, 'notes.txt'))).toBe(true);
    } finally {
      for (const dir of [primary, odd])
        Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
      rmSync(odd, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('keeps every lane it cannot inspect, and finishes the pass, when the worktree root cannot be read', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(124), fakeIssue(125)]);
    const lanes = [lane(124, false), lane(125, false)];
    const root = join(repo, 'wt');
    const logs: string[] = [];
    chmodSync(root, 0o000);
    try {
      expect(() =>
        reconcile(
          {
            ...ctxWith(io, `${hostname()}-${process.pid}-14`),
            log: (m: string) => logs.push(m),
          } as Context,
          new Set(),
        ),
      ).not.toThrow();
    } finally {
      chmodSync(root, 0o755);
    }
    try {
      for (const dir of lanes) {
        expect(existsSync(join(dir, 'a.txt'))).toBe(true);
        expect(
          logs.some((line) => line.includes(dir) && line.includes('cannot be inspected')),
        ).toBe(true);
      }
    } finally {
      for (const dir of lanes)
        Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
      for (const dir of lanes) rmSync(dir, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  const rescued = (issue: number) =>
    git(repo, 'for-each-ref', '--format=%(refname)', `refs/loop/rescued/issue-${issue}/`)
      .split('\n')
      .filter(Boolean);
  const logging = (io: FakeTracker, runId: string, logs: string[]) =>
    ({ ...ctxWith(io, runId), log: (m: string) => logs.push(m) }) as Context;
  /** Every `gh` call answers with `stdout`; a spawn `refuse` matches fails; one `idle` matches succeeds having done nothing; the rest run. */
  const spawning = (
    stdout: string,
    refuse: (args: string[]) => boolean = () => false,
    idle: (args: string[]) => boolean = () => false,
  ) => {
    const original = Bun.spawnSync;
    return spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (refuse(args))
        return { exitCode: 128, stdout: Buffer.from(''), stderr: Buffer.from('fatal: refused') };
      if (idle(args)) return { exitCode: 0, stdout: Buffer.from(''), stderr: Buffer.from('') };
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from(stdout), stderr: Buffer.from('') };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
  };
  const discard = (...dirs: string[]) => {
    for (const dir of dirs)
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
  };
  /** The ref a start's log says it kept a closed issue's work under: what an operator has to go on. */
  const loggedRef = (logs: string[], issue: number) =>
    new RegExp(
      `#${issue} is closed; kept the uncommitted work in its lane as (\\S+) and removed`,
    ).exec(logs.join('\n'))?.[1] ?? '';
  /** A checkout of the commit a rescue was made on, its index and files put back as operating.md says. */
  const recover = (ref: string, name: string) => {
    const dir = join(repo, 'wt', name);
    git(repo, 'worktree', 'add', '-q', '--detach', dir, `${ref}^1`);
    git(dir, 'stash', 'apply', '--index', ref);
    git(dir, 'read-tree', `${ref}^2`);
    return dir;
  };

  it("keeps a closed issue's uncommitted work under a ref, removes its lane, and says so once", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(141, { state: 'CLOSED' })]);
    const dir = lane(141, true);
    writeFileSync(join(dir, 'a.txt'), 'an edit nobody committed\n');
    writeFileSync(join(dir, 'notes-141.txt'), 'untracked, and only here\n');
    const status = git(dir, 'status', '--porcelain');
    expect(status).toBe('M a.txt\n?? notes-141.txt');
    const sibling = join(repo, 'wt', 'issue-141-before');
    git(repo, 'worktree', 'add', '-q', '--detach', sibling, 'origin/main');
    const logs: string[] = [];
    reconcile(logging(io, `${hostname()}-${process.pid}-20`, logs), new Set());
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(sibling)).toBe(false);
    const refs = rescued(141);
    expect(refs).toHaveLength(1);
    expect(git(repo, 'show', `${refs[0]}:a.txt`)).toBe('an edit nobody committed');
    expect(git(repo, 'show', `${refs[0]}:notes-141.txt`)).toBe('untracked, and only here');
    // The lane's own commit, which no remote has, is the parent: the ref holds it too.
    expect(git(repo, 'rev-parse', `${refs[0]}^`)).toBe(git(repo, 'rev-parse', 'fix/work-141'));
    // Nothing was staged, so the index the second parent holds is that commit's own tree.
    expect(git(repo, 'rev-parse', `${refs[0]}^2^{tree}`)).toBe(
      git(repo, 'rev-parse', 'fix/work-141^{tree}'),
    );
    expect(logs.filter((l) => l.includes('#141'))).toEqual([
      expect.stringMatching(
        new RegExp(
          `^reconcile: #141 is closed; kept the uncommitted work in its lane as ${refs[0]} and removed .*issue-141$`,
        ),
      ),
    ]);
    // The next start has nothing of #141's to find, so it says nothing about it.
    const again: string[] = [];
    reconcile(logging(io, `${hostname()}-${process.pid}-21`, again), new Set());
    expect(again.filter((l) => l.includes('#141'))).toEqual([]);
    expect(rescued(141)).toEqual(refs);
    // With nothing staged, `git stash apply --index` alone brings the untracked file back staged;
    // the index read from the second parent puts it back untracked, its bytes as they were.
    const back = join(repo, 'wt', 'recovered-141');
    git(repo, 'worktree', 'add', '-q', '--detach', back, `${refs[0]}^1`);
    try {
      git(back, 'stash', 'apply', '--index', refs[0]);
      expect(git(back, 'status', '--porcelain')).toBe('M a.txt\nA  notes-141.txt');
      git(back, 'read-tree', `${refs[0]}^2`);
      expect(git(back, 'status', '--porcelain')).toBe(status);
      expect(readFileSync(join(back, 'a.txt'), 'utf8')).toBe('an edit nobody committed\n');
      expect(readFileSync(join(back, 'notes-141.txt'), 'utf8')).toBe('untracked, and only here\n');
    } finally {
      discard(back);
    }
  });

  it("still leaves an open issue's dirty lane for inspection, with nothing staged and no ref", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(142)]);
    const dir = lane(142, false);
    writeFileSync(join(dir, 'notes-142.txt'), 'untracked, and only here\n');
    const logs: string[] = [];
    // The issue already carries its dead letter, so the pass writes nothing.
    const spy = spawning('OPEN loop/dlq: work');
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-22`, logs), new Set());
      expect(logs.join('\n')).toContain(
        '#142 has uncommitted work and no pull request; leaving it for inspection',
      );
      expect(git(dir, 'status', '--porcelain')).toBe('?? notes-142.txt');
      expect(rescued(142)).toEqual([]);
    } finally {
      spy.mockRestore();
      discard(dir);
    }
  });

  it("keeps a closed issue's dirty lane that holds a checkout of its own, staging nothing, and its sibling beside it", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(143, { state: 'CLOSED' })]);
    const dir = lane(143, false);
    writeFileSync(join(dir, 'notes-143.txt'), 'untracked, and only here\n');
    git(dir, 'init', '-q', '-b', 'main', join(dir, 'nested'));
    const sibling = join(repo, 'wt', 'issue-143-before');
    git(repo, 'worktree', 'add', '-q', '--detach', sibling, 'origin/main');
    const logs: string[] = [];
    const spy = spawning('CLOSED');
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-23`, logs), new Set());
      expect(logs.join('\n')).toContain(`it holds the checkout ${join(dir, 'nested')}`);
      expect(git(dir, 'status', '--porcelain').split('\n').sort()).toEqual([
        '?? nested/',
        '?? notes-143.txt',
      ]);
      expect(existsSync(sibling)).toBe(true);
      expect(rescued(143)).toEqual([]);
    } finally {
      spy.mockRestore();
      discard(sibling, dir);
    }
  });

  it('writes one ref, not one at every start, for a closed issue whose lane git will not remove', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(144, { state: 'CLOSED' })]);
    const dir = lane(144, false);
    writeFileSync(join(dir, 'notes-144.txt'), 'untracked, and only here\n');
    const logs: string[] = [];
    const spy = spawning(
      'CLOSED',
      (args) => args[0] === 'git' && args[1] === 'worktree' && args[2] === 'remove',
    );
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-24`, logs), new Set());
      const refs = rescued(144);
      expect(refs).toHaveLength(1);
      // Keeping the work staged nothing in the lane that stayed.
      expect(git(dir, 'status', '--porcelain')).toBe('?? notes-144.txt');
      // A second on, the same work makes a commit with another name: only finding the first ref
      // keeps the count at one.
      Bun.sleepSync(1100);
      reconcile(logging(io, `${hostname()}-${process.pid}-25`, logs), new Set());
      expect(rescued(144)).toEqual(refs);
      expect(git(repo, 'show', `${refs[0]}:notes-144.txt`)).toBe('untracked, and only here');
      expect(existsSync(join(dir, 'notes-144.txt'))).toBe(true);
      expect(logs.join('\n')).toContain('git would not remove it');
      expect(logs.join('\n')).not.toContain('#144 is closed; kept');
      // The same files with one of them staged since are other work: a ref of its own, whose
      // second parent holds that index.
      git(dir, 'add', 'notes-144.txt');
      reconcile(logging(io, `${hostname()}-${process.pid}-28`, logs), new Set());
      const later = rescued(144).filter((ref) => !refs.includes(ref));
      expect(later).toHaveLength(1);
      expect(git(repo, 'rev-parse', `${later[0]}^{tree}`)).toBe(
        git(repo, 'rev-parse', `${refs[0]}^{tree}`),
      );
      expect(git(repo, 'show', `${later[0]}^2:notes-144.txt`)).toBe('untracked, and only here');
      expect(git(dir, 'status', '--porcelain')).toBe('A  notes-144.txt');
      // The same index and files on another commit are other work again: its ref sits on that one.
      const moved = git(dir, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'the same tree');
      git(dir, 'reset', '-q', '--soft', moved);
      reconcile(logging(io, `${hostname()}-${process.pid}-33`, logs), new Set());
      const last = rescued(144).filter((ref) => !refs.includes(ref) && ref !== later[0]);
      expect(last).toHaveLength(1);
      expect(git(repo, 'rev-parse', `${last[0]}^1`, `${last[0]}^2^`)).toBe(`${moved}\n${moved}`);
    } finally {
      spy.mockRestore();
      discard(dir);
    }
  });

  it('keeps a dirty lane whose issue state cannot be read: only a closed issue loses its lane', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(145, { state: 'CLOSED' })]);
    const dir = lane(145, false);
    writeFileSync(join(dir, 'notes-145.txt'), 'untracked, and only here\n');
    // The claim read answers; the state read after it does not.
    const view = io.view.bind(io);
    let reads = 0;
    io.view = (n: number) => {
      if (n === 145 && ++reads > 1) throw new Error('the tracker could not be reached');
      return view(n);
    };
    const logs: string[] = [];
    const spy = spawning('CLOSED');
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-26`, logs), new Set());
      expect(reads).toBe(2);
      expect(logs.join('\n')).toContain('#145 has uncommitted work and no pull request');
      expect(git(dir, 'status', '--porcelain')).toBe('?? notes-145.txt');
      expect(rescued(145)).toEqual([]);
    } finally {
      spy.mockRestore();
      discard(dir);
    }
  });

  it('keeps a staged edit and the different edit made after it, each read back through the logged ref', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(146, { state: 'CLOSED' })]);
    const dir = lane(146, true);
    writeFileSync(join(dir, 'a.txt'), 'the staged edit\n');
    git(dir, 'add', 'a.txt');
    writeFileSync(join(dir, 'a.txt'), 'a different edit, after it\n');
    const status = git(dir, 'status', '--porcelain');
    expect(status).toBe('MM a.txt');
    const logs: string[] = [];
    reconcile(logging(io, `${hostname()}-${process.pid}-29`, logs), new Set());
    expect(existsSync(dir)).toBe(false);
    const ref = loggedRef(logs, 146);
    expect(rescued(146)).toEqual([ref]);
    expect(git(repo, 'show', `${ref}:a.txt`)).toBe('a different edit, after it');
    expect(git(repo, 'show', `${ref}^2:a.txt`)).toBe('the staged edit');
    // Both commits sit on the lane's own commit, which no remote has.
    const head = git(repo, 'rev-parse', 'fix/work-146');
    expect(git(repo, 'rev-parse', `${ref}^1`, `${ref}^2^`)).toBe(`${head}\n${head}`);
    const back = recover(ref, 'recovered-146');
    try {
      expect(git(back, 'status', '--porcelain')).toBe(status);
      expect(git(back, 'show', ':a.txt')).toBe('the staged edit');
      expect(readFileSync(join(back, 'a.txt'), 'utf8')).toBe('a different edit, after it\n');
    } finally {
      discard(back);
    }
  });

  it('keeps a staged addition whose file was then deleted from disk, read back through the logged ref', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(147, { state: 'CLOSED' })]);
    const dir = lane(147, false);
    writeFileSync(join(dir, 'staged-147.txt'), 'staged, then deleted from disk\n');
    git(dir, 'add', 'staged-147.txt');
    rmSync(join(dir, 'staged-147.txt'));
    const status = git(dir, 'status', '--porcelain');
    expect(status).toBe('AD staged-147.txt');
    const logs: string[] = [];
    reconcile(logging(io, `${hostname()}-${process.pid}-30`, logs), new Set());
    expect(existsSync(dir)).toBe(false);
    const ref = loggedRef(logs, 147);
    expect(rescued(147)).toEqual([ref]);
    // The file is in the index the second parent holds and, as on disk, not in the working tree.
    expect(git(repo, 'show', `${ref}^2:staged-147.txt`)).toBe('staged, then deleted from disk');
    expect(git(repo, 'ls-tree', '-r', '--name-only', ref)).toBe('a.txt');
    const back = recover(ref, 'recovered-147');
    try {
      expect(git(back, 'status', '--porcelain')).toBe(status);
      expect(git(back, 'show', ':staged-147.txt')).toBe('staged, then deleted from disk');
      expect(existsSync(join(back, 'staged-147.txt'))).toBe(false);
    } finally {
      discard(back);
    }
  });

  it("leaves a closed issue's lane staged as it was, and standing, when its work cannot be kept", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(148, { state: 'CLOSED' })]);
    const dir = lane(148, false);
    writeFileSync(join(dir, 'a.txt'), 'the staged edit\n');
    writeFileSync(join(dir, 'staged-148.txt'), 'staged, then deleted from disk\n');
    git(dir, 'add', '.');
    writeFileSync(join(dir, 'a.txt'), 'a different edit, after it\n');
    rmSync(join(dir, 'staged-148.txt'));
    writeFileSync(join(dir, 'notes-148.txt'), 'untracked, and only here\n');
    const state = () => [git(dir, 'status', '--porcelain'), git(dir, 'ls-files', '--stage')];
    const before = state();
    expect(before[0].split('\n')).toEqual(['MM a.txt', 'AD staged-148.txt', '?? notes-148.txt']);
    const logs: string[] = [];
    const spy = spawning('CLOSED', (args) => args[0] === 'git' && args[1] === 'commit-tree');
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-31`, logs), new Set());
      expect(logs.join('\n')).toContain(
        `leaving ${dir}: its uncommitted work could not be kept under a ref (fatal: refused)`,
      );
      expect(state()).toEqual(before);
      expect(git(dir, 'show', ':a.txt')).toBe('the staged edit');
      expect(git(dir, 'show', ':staged-148.txt')).toBe('staged, then deleted from disk');
      expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('a different edit, after it\n');
      expect(rescued(148)).toEqual([]);
      // The copy of the index the trees were written through is gone too.
      const admin = git(dir, 'rev-parse', '--path-format=absolute', '--git-dir');
      expect(readdirSync(admin).filter((name) => name.includes('rescue'))).toEqual([]);
    } finally {
      spy.mockRestore();
      discard(dir);
    }
  });

  it("keeps a closed issue's lane stopped on a merge conflict, its index as the merge left it", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(149, { state: 'CLOSED' })]);
    const dir = lane(149, true);
    writeFileSync(join(dir, 'a.txt'), 'ours\n');
    git(dir, 'commit', '-q', '-am', 'ours');
    git(dir, 'switch', '-q', '--detach', 'origin/main');
    writeFileSync(join(dir, 'a.txt'), 'theirs\n');
    git(dir, 'commit', '-q', '-am', 'theirs');
    const theirs = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'switch', '-q', 'fix/work-149');
    expect(Bun.spawnSync(['git', 'merge', '-q', theirs], { cwd: dir }).exitCode).toBe(1);
    const state = () => [git(dir, 'status', '--porcelain'), git(dir, 'ls-files', '--stage')];
    const before = state();
    expect(before[0]).toBe('UU a.txt');
    const logs: string[] = [];
    const spy = spawning('CLOSED');
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-32`, logs), new Set());
      // No tree holds the three versions of a path an unresolved merge keeps in the index.
      expect(logs.join('\n')).toContain(
        `leaving ${dir}: its uncommitted work could not be kept under a ref (its index holds an unresolved merge`,
      );
      expect(state()).toEqual(before);
      expect(rescued(149)).toEqual([]);
    } finally {
      spy.mockRestore();
      discard(dir);
    }
  });

  it('keeps edits to files git was told not to look at, each read back through the logged ref', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(150, { state: 'CLOSED' })]);
    const dir = lane(150, true);
    for (const name of ['b.txt', 'c.txt', 'gone.txt'])
      writeFileSync(join(dir, name), `${name} as committed\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: more files for 150');
    git(dir, 'update-index', '--skip-worktree', 'a.txt', 'c.txt', 'gone.txt');
    git(dir, 'update-index', '--assume-unchanged', 'b.txt', 'c.txt');
    writeFileSync(join(dir, 'a.txt'), 'an edit behind skip-worktree\n');
    writeFileSync(join(dir, 'b.txt'), 'an edit behind assume-unchanged\n');
    writeFileSync(join(dir, 'c.txt'), 'an edit behind both\n');
    // Absent and marked skip-worktree, as a sparse checkout leaves a file it does not hold.
    rmSync(join(dir, 'gone.txt'));
    writeFileSync(join(dir, 'notes-150.txt'), 'untracked, and only here\n');
    // Only the untracked file is reported; it alone makes the lane one that holds uncommitted work.
    expect(git(dir, 'status', '--porcelain')).toBe('?? notes-150.txt');
    const logs: string[] = [];
    reconcile(logging(io, `${hostname()}-${process.pid}-34`, logs), new Set());
    expect(existsSync(dir)).toBe(false);
    const ref = loggedRef(logs, 150);
    expect(rescued(150)).toEqual([ref]);
    expect(git(repo, 'show', `${ref}:a.txt`)).toBe('an edit behind skip-worktree');
    expect(git(repo, 'show', `${ref}:b.txt`)).toBe('an edit behind assume-unchanged');
    expect(git(repo, 'show', `${ref}:c.txt`)).toBe('an edit behind both');
    expect(git(repo, 'show', `${ref}:notes-150.txt`)).toBe('untracked, and only here');
    // The absent file is no deletion: the working tree holds it as the index did.
    expect(git(repo, 'show', `${ref}:gone.txt`)).toBe('gone.txt as committed');
    // Nothing was staged: the index the second parent holds is the lane's commit, edits apart.
    expect(git(repo, 'rev-parse', `${ref}^2^{tree}`)).toBe(
      git(repo, 'rev-parse', 'fix/work-150^{tree}'),
    );
    const back = recover(ref, 'recovered-150');
    try {
      // The marks are in no commit, so the edits come back as edits git reports.
      expect(git(back, 'status', '--porcelain')).toBe(
        'M a.txt\n M b.txt\n M c.txt\n?? notes-150.txt',
      );
      expect(readFileSync(join(back, 'a.txt'), 'utf8')).toBe('an edit behind skip-worktree\n');
      expect(readFileSync(join(back, 'b.txt'), 'utf8')).toBe('an edit behind assume-unchanged\n');
      expect(readFileSync(join(back, 'c.txt'), 'utf8')).toBe('an edit behind both\n');
      expect(readFileSync(join(back, 'notes-150.txt'), 'utf8')).toBe('untracked, and only here\n');
    } finally {
      discard(back);
    }
  });

  it('keeps an edit outside the cone of a sparse checkout, and no deletion for the files it does not hold', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(151, { state: 'CLOSED' })]);
    const dir = lane(151, true);
    for (const name of ['kept/in.txt', 'apart/out.txt', 'apart/other.txt']) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), `${name} as committed\n`);
    }
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: two directories for 151');
    git(dir, 'sparse-checkout', 'set', '--cone', 'kept');
    expect(existsSync(join(dir, 'apart'))).toBe(false);
    mkdirSync(join(dir, 'apart'));
    writeFileSync(join(dir, 'apart', 'out.txt'), 'an edit outside the cone\n');
    expect(git(dir, 'status', '--porcelain')).toBe('M apart/out.txt');
    const logs: string[] = [];
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-35`, logs), new Set());
      expect(existsSync(dir)).toBe(false);
      const ref = loggedRef(logs, 151);
      expect(rescued(151)).toEqual([ref]);
      expect(git(repo, 'show', `${ref}:apart/out.txt`)).toBe('an edit outside the cone');
      expect(git(repo, 'show', `${ref}:apart/other.txt`)).toBe('apart/other.txt as committed');
      expect(git(repo, 'show', `${ref}:kept/in.txt`)).toBe('kept/in.txt as committed');
    } finally {
      discard(dir);
    }
  });

  it("keeps a file edited in the second it was staged, which only an index as old as the lane's own shows", () => {
    const dir = lane(152, false);
    const file = join(dir, 'f-152.txt');
    const index = git(dir, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
    const second = (path: string) => Math.floor(statSync(path).mtimeMs / 1000);
    // Staged, then edited to the same size, all inside one second: the file's size and times are
    // what the index recorded, and git reads it only because the index is no newer than it.
    let tries = 0;
    for (;;) {
      writeFileSync(file, 'aaa\n');
      const written = second(file);
      git(dir, 'add', 'f-152.txt');
      writeFileSync(file, 'bbb\n');
      if (second(index) === written && second(file) === written) break;
      expect(++tries).toBeLessThan(20);
    }
    // A second on, so a copy of the index dated when it was made would be newer than the file.
    Bun.sleepSync(1100);
    try {
      const ref = keepUncommittedWork(ctxFor([]), 152, dir);
      expect(git(repo, 'show', `${ref}:f-152.txt`)).toBe('bbb');
      expect(git(repo, 'show', `${ref}^2:f-152.txt`)).toBe('aaa');
    } finally {
      discard(dir);
    }
  });

  it("keeps a closed issue's lane when staging its files leaves one of them out of the commit", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(153, { state: 'CLOSED' })]);
    const dir = lane(153, false);
    writeFileSync(join(dir, 'a.txt'), 'an edit nobody committed\n');
    writeFileSync(join(dir, 'notes-153.txt'), 'untracked, and only here\n');
    const state = () => [git(dir, 'status', '--porcelain'), git(dir, 'ls-files', '--stage')];
    const before = state();
    const logs: string[] = [];
    // A `git add` that succeeds and stages nothing, as it does for a path it was told to pass over.
    const spy = spawning(
      'CLOSED',
      () => false,
      (args) => args.includes('add') && args.includes('--all'),
    );
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-36`, logs), new Set());
      expect(logs.join('\n')).toContain(
        `leaving ${dir}: its uncommitted work could not be kept under a ref (staging its files left 2 path(s) out, a.txt among them)`,
      );
      expect(state()).toEqual(before);
      expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('an edit nobody committed\n');
      expect(rescued(153)).toEqual([]);
      const admin = git(dir, 'rev-parse', '--path-format=absolute', '--git-dir');
      expect(readdirSync(admin).filter((name) => name.includes('rescue'))).toEqual([]);
    } finally {
      spy.mockRestore();
      discard(dir);
    }
  });

  it("keeps a closed issue's lane while a file sits in the directory of a submodule that was never checked out, which git neither reports nor stages", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(154, { state: 'CLOSED' })]);
    const dir = lane(154, true);
    // A submodule entry, as `git submodule add` commits one; a lane holds no checkout of it.
    git(dir, 'update-index', '--add', '--cacheinfo', `160000,${git(dir, 'rev-parse', 'HEAD')},sub`);
    writeFileSync(join(dir, '.gitignore'), '*.log\n');
    git(dir, 'add', '.gitignore');
    git(dir, 'commit', '-q', '-m', 'fix: a submodule entry for 154');
    mkdirSync(join(dir, 'sub', 'below'), { recursive: true });
    const inside = join(dir, 'sub', 'below', 'inside.txt');
    writeFileSync(inside, 'below a submodule entry, and only here\n');
    writeFileSync(join(dir, 'sub', 'z-154.txt'), 'beside it, and only here\n');
    writeFileSync(join(dir, 'notes-154.txt'), 'untracked, and only here\n');
    writeFileSync(join(dir, 'build.log'), 'ignored\n');
    const state = () => [git(dir, 'status', '--porcelain'), git(dir, 'ls-files', '--stage')];
    const before = state();
    // git says nothing of the file below `sub`, and will not say whether it ignores it.
    expect(before[0]).toBe('?? notes-154.txt');
    expect(git(dir, 'ls-files', '--others')).toBe('build.log\nnotes-154.txt');
    expect(
      Bun.spawnSync(['git', 'check-ignore', 'sub/below/inside.txt'], { cwd: dir }).exitCode,
    ).toBe(128);
    const refused = (run: number, what: string) => {
      const logs: string[] = [];
      reconcile(logging(io, `${hostname()}-${process.pid}-${run}`, logs), new Set());
      expect(logs.filter((l) => l.includes('issue-154'))).toEqual([
        `  leaving ${dir}: its uncommitted work could not be kept under a ref (${what})`,
      ]);
      expect(state()).toEqual(before);
      expect(rescued(154)).toEqual([]);
      const admin = git(dir, 'rev-parse', '--path-format=absolute', '--git-dir');
      expect(readdirSync(admin).filter((name) => name.includes('rescue'))).toEqual([]);
    };
    try {
      // At every start, as for any lane whose work cannot be kept; the first path in order is named.
      for (const run of [37, 38]) {
        refused(
          run,
          '2 file(s) in it are neither in the commit nor ignored, "sub/below/inside.txt" among them',
        );
        expect(readFileSync(inside, 'utf8')).toBe('below a submodule entry, and only here\n');
      }
      // A link is held as a file is: what it points at is text only the lane has.
      rmSync(join(dir, 'sub', 'z-154.txt'));
      renameSync(inside, join(dir, 'inside-154.txt'));
      before[0] = '?? inside-154.txt\n?? notes-154.txt';
      symlinkSync('nowhere-at-all', join(dir, 'sub', 'below', 'link'));
      refused(
        39,
        '1 file(s) in it are neither in the commit nor ignored, "sub/below/link" among them',
      );
      // Moved to where git looks, the file is kept and the lane goes. What is left behind holds
      // nothing a commit could: the entry's directories, an ignored file, and a named pipe.
      rmSync(join(dir, 'sub', 'below', 'link'));
      expect(Bun.spawnSync(['mkfifo', join(dir, 'sub', 'pipe')]).exitCode).toBe(0);
      const logs: string[] = [];
      reconcile(logging(io, `${hostname()}-${process.pid}-44`, logs), new Set());
      expect(existsSync(dir)).toBe(false);
      const ref = loggedRef(logs, 154);
      expect(rescued(154)).toEqual([ref]);
      expect(git(repo, 'ls-tree', '-r', '--name-only', ref).split('\n')).toEqual([
        '.gitignore',
        'a.txt',
        'inside-154.txt',
        'notes-154.txt',
        'sub',
        'work-154.txt',
      ]);
      expect(git(repo, 'show', `${ref}:inside-154.txt`)).toBe(
        'below a submodule entry, and only here',
      );
    } finally {
      discard(dir);
    }
  });

  it('keeps the file that stands where the directory of a file marked skip-worktree was, and removes the lane', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(155, { state: 'CLOSED' })]);
    const dir = lane(155, true);
    mkdirSync(join(dir, 'deep'));
    writeFileSync(join(dir, 'deep', 'x.txt'), 'deep/x.txt as committed\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: a file in a directory for 155');
    git(dir, 'update-index', '--skip-worktree', 'deep/x.txt');
    rmSync(join(dir, 'deep'), { recursive: true });
    // The marked entry's file is as absent as a deleted one: nothing is at a path below a file.
    writeFileSync(join(dir, 'deep'), 'a file where the directory was\n');
    expect(git(dir, 'status', '--porcelain')).toBe('?? deep');
    const logs: string[] = [];
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-40`, logs), new Set());
      expect(existsSync(dir)).toBe(false);
      const ref = loggedRef(logs, 155);
      expect(rescued(155)).toEqual([ref]);
      expect(git(repo, 'ls-tree', '-r', '--name-only', ref).split('\n')).toEqual([
        'a.txt',
        'deep',
        'work-155.txt',
      ]);
      expect(git(repo, 'show', `${ref}:deep`)).toBe('a file where the directory was');
      // The index as it stood, the marked entry in it, is the second parent's.
      expect(git(repo, 'show', `${ref}^2:deep/x.txt`)).toBe('deep/x.txt as committed');
    } finally {
      discard(dir);
    }
  });

  it('keeps an edit to each of 501 files marked skip-worktree, one more than one call takes the mark off', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(156, { state: 'CLOSED' })]);
    const dir = lane(156, true);
    const names = Array.from(
      { length: 501 },
      (_, at) => `many/f-${String(at).padStart(3, '0')}.txt`,
    );
    mkdirSync(join(dir, 'many'));
    for (const name of names) writeFileSync(join(dir, name), 'as committed\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: 501 files for 156');
    git(dir, 'update-index', '--skip-worktree', '--', ...names);
    for (const name of names) writeFileSync(join(dir, name), 'an edit behind skip-worktree\n');
    writeFileSync(join(dir, 'notes-156.txt'), 'untracked, and only here\n');
    expect(git(dir, 'status', '--porcelain')).toBe('?? notes-156.txt');
    const edited = git(dir, 'hash-object', names[0]);
    const logs: string[] = [];
    try {
      reconcile(logging(io, `${hostname()}-${process.pid}-41`, logs), new Set());
      expect(existsSync(dir)).toBe(false);
      const ref = loggedRef(logs, 156);
      expect(rescued(156)).toEqual([ref]);
      // Every one of them holds the edit, the last of the first call and the one after it included.
      expect(git(repo, 'ls-tree', '-r', ref, 'many/').split('\n')).toEqual(
        names.map((name) => `100644 blob ${edited}\t${name}`),
      );
    } finally {
      discard(dir);
    }
  });

  it("keeps a closed issue's lane while a marked file's name does not read as UTF-8 text, and the edit under that name once the mark is off", () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(157, { state: 'CLOSED' })]);
    const dir = lane(157, false);
    // The byte 0xff is in no UTF-8 text; a shell writes the name, since an argument here is text.
    const inLane = (script: string) => {
      const run = Bun.spawnSync(['sh', '-c', script], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
      if (run.exitCode !== 0) throw new Error(`${script}: ${run.stderr.toString()}`);
      return run.stdout.toString();
    };
    const name = `"$(printf 'odd\\377.txt')"`;
    inLane(
      `printf 'as committed\\n' > ${name} && git add . && git -c user.name=t -c user.email=t@t commit -q -m 'fix: a name that is not text' && git update-index --skip-worktree -- ${name} && printf 'an edit behind skip-worktree\\n' > ${name}`,
    );
    writeFileSync(join(dir, 'notes-157.txt'), 'untracked, and only here\n');
    const state = () => [git(dir, 'status', '--porcelain'), git(dir, 'ls-files', '--stage')];
    const before = state();
    expect(before[0]).toBe('?? notes-157.txt');
    try {
      const logs: string[] = [];
      reconcile(logging(io, `${hostname()}-${process.pid}-42`, logs), new Set());
      expect(logs.join('\n')).toContain(
        `leaving ${dir}: its uncommitted work could not be kept under a ref (the marked file "odd\uFFFD.txt" has a name that does not read as UTF-8 text, so whether it is on disk cannot be told; take the mark off it)`,
      );
      expect(state()).toEqual(before);
      expect(inLane(`cat ${name}`)).toBe('an edit behind skip-worktree\n');
      expect(rescued(157)).toEqual([]);
      // With the mark off, as the line says, git reports the edit and keeps it under its own name.
      inLane(`git update-index --no-skip-worktree -- ${name}`);
      const again: string[] = [];
      reconcile(logging(io, `${hostname()}-${process.pid}-43`, again), new Set());
      expect(existsSync(dir)).toBe(false);
      const ref = loggedRef(again, 157);
      expect(rescued(157)).toEqual([ref]);
      const shown = Bun.spawnSync(['sh', '-c', `git show ${ref}:${name}`], { cwd: repo });
      expect(shown.stdout.toString()).toBe('an edit behind skip-worktree\n');
    } finally {
      discard(dir);
    }
  });

  it('does not keep work, asked directly, from a lane with a directory it cannot read or a file named .git below its root', () => {
    const dir = lane(158, false);
    writeFileSync(join(dir, 'notes-158.txt'), 'untracked, and only here\n');
    mkdirSync(join(dir, 'shut'));
    writeFileSync(join(dir, 'shut', 'unseen.txt'), 'in a directory nobody can read\n');
    const refs = () => git(repo, 'for-each-ref', 'refs/loop/rescued/issue-158/');
    try {
      chmodSync(join(dir, 'shut'), 0o000);
      try {
        expect(() => keepUncommittedWork(ctxFor([]), 158, dir)).toThrow(
          'its directory "shut" cannot be read (EACCES)',
        );
      } finally {
        chmodSync(join(dir, 'shut'), 0o755);
      }
      rmSync(join(dir, 'shut'), { recursive: true });
      // git stages the file beside it and passes over the `.git` without a word.
      mkdirSync(join(dir, 'inner'));
      writeFileSync(join(dir, 'inner', '.git'), 'not a checkout, only text\n');
      writeFileSync(join(dir, 'inner', 'beside.txt'), 'beside it\n');
      expect(() => keepUncommittedWork(ctxFor([]), 158, dir)).toThrow(
        '1 file(s) in it are neither in the commit nor ignored, "inner/.git" among them',
      );
      expect(refs()).toBe('');
      expect(git(dir, 'status', '--porcelain')).toBe('?? inner/\n?? notes-158.txt');
    } finally {
      discard(dir);
    }
  });
});

describe('resuming a pull request in its lane', () => {
  it('pushes commits an earlier run left unpushed on the branch, rather than resetting them away', () => {
    const lines: string[] = [];
    const dir = lane(83, true, 'fix/resume-83');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/fix/resume-83');
    git(dir, 'branch', '-q', '--set-upstream-to=origin/fix/resume-83');
    // The revision a stopped run committed and never pushed.
    writeFileSync(join(dir, 'revision.txt'), 'the reviewer asked for this\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: the revision');
    const revision = git(dir, 'rev-parse', 'HEAD');
    const out = worktreeAtPullRequest(ctxFor(lines), 83, 'fix/resume-83');
    expect(git(out, 'rev-parse', 'HEAD')).toBe(revision);
    expect(git(repo, 'ls-remote', 'origin', 'refs/heads/fix/resume-83').split('\t')[0]).toBe(
      revision,
    );
  });

  it('keeps commits on another branch under a ref and refuses, rather than resetting them away', () => {
    const lines: string[] = [];
    const dir = lane(84, true, 'fix/elsewhere-84');
    const sha = git(dir, 'rev-parse', 'HEAD');
    git(repo, 'push', '-q', 'origin', 'origin/main:refs/heads/fix/resume-84');
    expect(() => worktreeAtPullRequest(ctxFor(lines), 84, 'fix/resume-84')).toThrow(
      /holds commits no remote has/,
    );
    expect(existsSync(dir)).toBe(true);
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-84/${sha.slice(0, 12)}`)).toBe(sha);
  });
});

describe('resetting a lane for a retry', () => {
  it('gives commits no remote has a ref of their own before deleting the branch that held them', () => {
    const dir = lane(85, true, 'fix/inherited-85');
    const sha = git(dir, 'rev-parse', 'HEAD');
    resetLane(ctxFor([]), 85, dir);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-85/${sha.slice(0, 12)}`)).toBe(sha);
  });
});
