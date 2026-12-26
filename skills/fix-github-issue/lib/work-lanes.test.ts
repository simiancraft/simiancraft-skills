import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import { type CodeBrief, runCode } from '../../code-github-issue/lib/code.ts';
import {
  decidingCommand,
  gateText,
  type ProveBrief,
  runProve,
} from '../../prove-github-issue/lib/prove.ts';
import { agentCapMs } from './agent.ts';
import { ciCommandFault, ciEnvironmentFault, type ProjectConfig } from './config.ts';
import { type Context, createContext } from './context.ts';
import { ENGINES } from './engines.ts';
import {
  canonicalPath,
  checkoutAt,
  dirtyPaths,
  inFlight,
  keepsOut,
  laneOwner,
  lockLane,
  nestedCheckout,
  releaseBranch,
  releaseLaneLocks,
  removeLane,
  removeStrayWorktrees,
  removeWorktree,
  resetLane,
  unlockLane,
  worktreeAtPullRequest,
  worktreeFor,
} from './lane.ts';
import {
  catchUp,
  confirmWorkerClose,
  fixIssue,
  placeWork,
  redriveIssue,
  retireLane,
} from './pipeline.ts';
import { resumeStranded, strandedVerdict } from './resume.ts';
import {
  codedComment,
  coderMakers,
  latestStep,
  provenanceRefusal,
  unprovedComment,
} from './work-markers.ts';

/** A real remote and real lanes: whether a push happened is only a fact on disk. */
let scratch: string;
let repo: string;
let base: string;
const BOT = 'loop-bot';
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'work-lanes-'));
  repo = join(scratch, 'repo');
  git(scratch, 'init', '-q', '--bare', '-b', 'main', join(scratch, 'origin.git'));
  git(scratch, 'clone', '-q', join(scratch, 'origin.git'), repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  base = git(repo, 'rev-parse', 'HEAD');
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PROJECT = {
  name: 'Test',
  repo: 'o/lanes',
  remote: 'origin',
  baseBranch: 'main',
  evidenceBranch: 'evidence',
  checkCommand: 'true',
  installCommand: 'true',
  conventionDocs: [],
  sizingScale: 'fib',
  sharedServices: [],
  portBase: 9000,
  portSpan: 10,
  pathAliases: [],
  sourceExtensions: ['.ts'],
  alwaysInvalidates: [],
  touchPaths: { migration: [], ci: [] },
  worktreeRoot: 'wt',
} as ProjectConfig;

function context(io: FakeTracker, answer: string, project: ProjectConfig = PROJECT): Context {
  return createContext({
    project,
    knobs: {
      autoMerge: 'never',
      maxReviewRounds: 3,
      checksTimeoutMinutes: 1,
      smokeTimeoutMinutes: 1,
    },
    seats: { worker: { engine: 'fixture', model: answer }, reviewer: { engine: 'fixture2' } },
    repoRoot: repo,
    invokeRoot: repo,
    promptsDirs: [join(import.meta.dir, '..', 'prompts')],
    dryRun: false,
    runDir: join(scratch, 'runs'),
    botLogin: BOT,
    io,
    log: () => {},
    step: () => {},
  });
}

/** A lane as the pipeline cuts one, detached at the base. */
function lane(issue: number): string {
  const dir = join(repo, 'wt', `issue-${issue}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(repo, 'wt'), { recursive: true });
  git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
  return dir;
}

/** A coder's work: a commit on its branch, pushed unless told otherwise. */
function code(dir: string, branch: string, push = true): string {
  git(dir, 'switch', '-q', '-c', branch);
  writeFileSync(join(dir, `${branch.replaceAll('/', '-')}.txt`), 'the change\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', `fix: ${branch}`);
  if (push) git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  return git(dir, 'rev-parse', 'HEAD');
}

const answerFile = (name: string, body: object) => {
  const path = join(scratch, `${name}.json`);
  writeFileSync(path, JSON.stringify(body));
  return path;
};
const issue = (n: number) => ({
  number: n,
  title: 't',
  createdAt: '2026-10-27T00:00:00Z',
  labels: [{ name: 'size: 1' }],
});

describe('the Work markers', () => {
  it('round-trip a coded push and its hand-off, and the newest of two is the standing fact', () => {
    const coded = codedComment(
      'run-1',
      {
        branch: 'fix/x-1',
        sha: 'a'.repeat(40),
        gated: 'b'.repeat(40),
        touches: ['code', 'ci'],
        maker: 'openai',
      },
      'changed x; run the x test',
    );
    const step = latestStep([{ author: BOT, body: coded }], BOT);
    expect(step).toEqual({
      kind: 'coded',
      sha: 'a'.repeat(40),
      branch: 'fix/x-1',
      gated: 'b'.repeat(40),
      touches: ['code', 'ci'],
      handoff: 'changed x; run the x test',
      maker: 'openai',
    });
    const refused = unprovedComment(
      'run-1',
      'fix/x-1',
      'a'.repeat(40),
      'the x test still fails on an empty list',
    );
    expect(
      latestStep(
        [
          { author: BOT, body: coded },
          { author: BOT, body: refused },
        ],
        BOT,
      ),
    ).toEqual({
      kind: 'unproved',
      sha: 'a'.repeat(40),
      branch: 'fix/x-1',
      brief: 'the x test still fails on an empty list',
    });
  });

  it("trusts only the bot's markers: a person pasting one moves nothing", () => {
    const coded = codedComment(
      'run-1',
      {
        branch: 'fix/x-1',
        sha: 'a'.repeat(40),
        gated: 'a'.repeat(40),
        touches: [],
        maker: 'openai',
      },
      'h',
    );
    expect(latestStep([{ author: 'someone', body: coded }], BOT)).toBeNull();
  });

  it("names every maker that coded a branch, across runs, from the bot's markers only", () => {
    const by = (run: string, branch: string, maker: string) =>
      codedComment(
        run,
        { branch, sha: 'a'.repeat(40), gated: 'a'.repeat(40), touches: [], maker },
        'h',
      );
    // Written before makers were recorded: its coder is unknown, so it names no maker.
    const older = `<!-- loop-step coded run=run-0 branch=fix/x-1 sha=${'a'.repeat(40)} gated=${'a'.repeat(40)} touches=code -->\nCoded.\n\nh`;
    const comments = [
      { author: BOT, body: older },
      { author: BOT, body: by('run-1', 'fix/x-1', 'anthropic') },
      { author: BOT, body: by('run-2', 'fix/x-1', 'openai') },
      { author: BOT, body: by('run-2', 'fix/y-2', 'google') },
      { author: 'someone', body: by('run-3', 'fix/x-1', 'google') },
    ];
    expect(coderMakers(comments, BOT, 'fix/x-1').sort()).toEqual(['anthropic', 'openai']);
    expect(coderMakers(comments, BOT, 'fix/z-3')).toEqual([]);
  });

  it('writes no maker for a catch-up whose coder is unknown, and refuses a review it cannot clear', () => {
    const unknown = codedComment(
      'run-4',
      { branch: 'fix/x-1', sha: 'b'.repeat(40), gated: 'b'.repeat(40), touches: [] },
      'h',
    );
    expect(unknown).not.toContain('maker=');
    const step = latestStep([{ author: BOT, body: unknown }], BOT);
    expect(step?.kind).toBe('coded');
    expect(step?.kind === 'coded' && step.maker).toBeUndefined();
    const thread = {
      comments: [
        {
          author: BOT,
          body: codedComment(
            'run-1',
            {
              branch: 'fix/x-1',
              sha: 'a'.repeat(40),
              gated: 'a'.repeat(40),
              touches: [],
              maker: 'anthropic',
            },
            'h',
          ),
        },
      ],
    };
    expect(provenanceRefusal(thread, BOT, 'fix/x-1', 'anthropic')).toBe(
      'it holds work coded by a model from anthropic (its loop-step markers record it)',
    );
    expect(provenanceRefusal(thread, BOT, 'fix/x-1', 'openai')).toBeNull();
    // Only markers on the head branch count; the caller passes the pull request's, as GitHub names it.
    expect(provenanceRefusal(thread, BOT, 'fix/other-1', 'anthropic')).toBeNull();
    expect(provenanceRefusal(null, BOT, 'fix/x-1', 'openai')).toBe(
      'its issue cannot be read, so who coded it is unknown',
    );
  });

  it('refuses a reviewer whose maker coded work never announced, or announced in a comment the REST listing lags on', () => {
    // A coder that pushed and died before announcing left only the label written before its turn.
    const unannounced = {
      labels: [{ name: 'loop/coded-by: anthropic' }, { name: 'loop/coded-by: openai' }],
      comments: [],
    };
    expect(provenanceRefusal(unannounced, BOT, 'fix/x-1', 'anthropic')).toBe(
      "a model from anthropic took a coding turn on it (its issue's loop/coded-by labels record it)",
    );
    expect(provenanceRefusal(unannounced, BOT, 'fix/x-1', 'google')).toBeNull();
    const lagging = {
      comments: [],
      unreconciled: [
        {
          author: BOT,
          body: codedComment(
            'run-1',
            {
              branch: 'fix/x-1',
              sha: 'a'.repeat(40),
              gated: 'a'.repeat(40),
              touches: [],
              maker: 'anthropic',
            },
            'h',
          ),
        },
      ],
    };
    expect(provenanceRefusal(lagging, BOT, 'fix/x-1', 'anthropic')).toBe(
      'it holds work coded by a model from anthropic (its loop-step markers record it)',
    );
  });

  it('refuses a field that would break the marker apart', () => {
    expect(() =>
      codedComment(
        'run-1',
        { branch: 'fix/x 1', sha: 'a', gated: 'a', touches: [], maker: 'openai' },
        'h',
      ),
    ).toThrow(/one token/);
  });
});

describe('where a first attempt starts, read from the remote and the tracker', () => {
  it('starts from the base when the issue carries no announcement', () => {
    const io = new FakeTracker(BOT, [fakeIssue(10)]);
    expect(placeWork(context(io, 'unused'), issue(10), lane(10), () => {})).toEqual({
      kind: 'code',
      brief: { kind: 'first' },
    });
  });

  it('proves, never codes again, a commit announced coded that is still the head of its branch: a kill during Proving costs only Proving', () => {
    const dir = lane(11);
    const sha = code(dir, 'fix/eleven-11');
    const fresh = lane(110);
    const io = new FakeTracker(BOT, [fakeIssue(11)]);
    io.comment(
      11,
      BOT,
      codedComment(
        'run-1',
        { branch: 'fix/eleven-11', sha, gated: sha, touches: ['code'], maker: 'openai' },
        'changed eleven',
      ),
    );
    const placed = placeWork(context(io, 'unused'), issue(11), fresh, () => {});
    expect(placed).toEqual({
      kind: 'prove',
      sha,
      handoff: 'changed eleven',
      coded: { branch: 'fix/eleven-11', gated: sha, touches: ['code'], maker: 'openai' },
    });
    // The lane is switched onto the announced branch, at the announced commit.
    expect(git(fresh, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/eleven-11');
    expect(git(fresh, 'rev-parse', 'HEAD')).toBe(sha);
  });

  it('codes again, on the same branch and with what could not be shown, after a refused proof', () => {
    const dir = lane(12);
    const sha = code(dir, 'fix/twelve-12');
    const io = new FakeTracker(BOT, [fakeIssue(12)]);
    io.comment(
      12,
      BOT,
      codedComment(
        'run-1',
        { branch: 'fix/twelve-12', sha, gated: sha, touches: [], maker: 'openai' },
        'h',
      ),
    );
    io.comment(
      12,
      BOT,
      unprovedComment('run-1', 'fix/twelve-12', sha, 'an empty list still throws'),
    );
    const placed = placeWork(context(io, 'unused'), issue(12), lane(120), () => {});
    expect(placed).toEqual({
      kind: 'code',
      brief: { kind: 'unproved', branch: 'fix/twelve-12', text: 'an empty list still throws' },
    });
  });

  it('continues with a coder a branch that moved past its announcement: nobody declared that work finished', () => {
    const dir = lane(13);
    const announced = code(dir, 'fix/thirteen-13');
    writeFileSync(join(dir, 'more.txt'), 'unannounced\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'wip');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/fix/thirteen-13');
    const io = new FakeTracker(BOT, [fakeIssue(13)]);
    io.comment(
      13,
      BOT,
      codedComment(
        'run-1',
        {
          branch: 'fix/thirteen-13',
          sha: announced,
          gated: announced,
          touches: [],
          maker: 'openai',
        },
        'h',
      ),
    );
    const placed = placeWork(context(io, 'unused'), issue(13), lane(130), () => {});
    expect(placed.kind).toBe('code');
    expect(placed.kind === 'code' && placed.brief.kind).toBe('continue');
  });

  it('starts from the base when the announced branch is gone from the remote', () => {
    const io = new FakeTracker(BOT, [fakeIssue(14)]);
    io.comment(
      14,
      BOT,
      codedComment(
        'run-1',
        { branch: 'fix/never-pushed-14', sha: base, gated: base, touches: [], maker: 'openai' },
        'h',
      ),
    );
    expect(placeWork(context(io, 'unused'), issue(14), lane(14), () => {})).toEqual({
      kind: 'code',
      brief: { kind: 'first' },
    });
  });
});

describe('placement finds the work a dead coder left, and ignores what already landed', () => {
  it('continues a branch of this issue that was pushed and never announced', () => {
    const dir = lane(15);
    code(dir, 'fix/fifteen-15');
    const fresh = lane(150);
    const placed = placeWork(
      context(new FakeTracker(BOT, [fakeIssue(15)]), 'unused'),
      issue(15),
      fresh,
      () => {},
    );
    expect(placed.kind === 'code' && placed.brief).toMatchObject({
      kind: 'continue',
      branch: 'fix/fifteen-15',
    });
    expect(git(fresh, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/fifteen-15');
  });

  it('detaches the dead lane that still holds the branch, keeping its commit where it stands', () => {
    const dir = lane(18);
    const sha = code(dir, 'fix/eighteen-18');
    const fresh = lane(180);
    placeWork(context(new FakeTracker(BOT, [fakeIssue(18)]), 'unused'), issue(18), fresh, () => {});
    expect(git(fresh, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/eighteen-18');
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
  });

  it('does not detach a locked worktree moved by hand onto a stale lane registration holding the branch', () => {
    const before = join(repo, 'wt', 'issue-106-before');
    const away = join(repo, 'wt', 'away-106');
    const locked = join(repo, 'wt', 'locked-106');
    git(repo, 'worktree', 'add', '-q', '--detach', before, 'origin/main');
    code(before, 'fix/x-106');
    renameSync(before, away);
    git(repo, 'worktree', 'add', '-q', '-f', locked, 'fix/x-106');
    git(repo, 'worktree', 'lock', locked);
    renameSync(locked, before);
    try {
      expect(() =>
        placeWork(
          context(new FakeTracker(BOT, [fakeIssue(106)]), 'unused'),
          issue(106),
          lane(1060),
          () => {},
        ),
      ).toThrow('not an abandoned lane');
      expect(git(before, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/x-106');
    } finally {
      renameSync(before, locked);
      git(repo, 'worktree', 'unlock', locked);
    }
  });

  it("does not detach a person's worktree nested below the root, even one whose path names the issue", () => {
    const nested = join(repo, 'wt', 'people', 'work-108');
    mkdirSync(dirname(nested), { recursive: true });
    git(repo, 'worktree', 'add', '-q', '--detach', nested, 'origin/main');
    code(nested, 'fix/x-108');
    expect(() =>
      placeWork(
        context(new FakeTracker(BOT, [fakeIssue(108)]), 'unused'),
        issue(108),
        lane(1080),
        () => {},
      ),
    ).toThrow('not an abandoned lane');
    expect(git(nested, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/x-108');
  });

  it('keeps a commit the dead lane never pushed under a rescue ref before the branch is reset', () => {
    const dir = lane(61);
    code(dir, 'fix/sixtyone-61');
    writeFileSync(join(dir, 'unpushed.txt'), 'only here\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'unpushed');
    const unpushed = git(dir, 'rev-parse', 'HEAD');
    placeWork(
      context(new FakeTracker(BOT, [fakeIssue(61)]), 'unused'),
      issue(61),
      lane(610),
      () => {},
    );
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-61/${unpushed.slice(0, 12)}`)).toBe(
      unpushed,
    );
  });

  it('removes the registration of a dead scratch lane whose directory is gone', () => {
    const dir = join(repo, 'wt', 'issue-62-before');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    code(dir, 'fix/sixtytwo-62');
    rmSync(dir, { recursive: true, force: true });
    const ctx = context(new FakeTracker(BOT, [fakeIssue(62)]), 'unused');
    const fresh = worktreeFor(ctx, 62);
    placeWork(ctx, issue(62), fresh, () => {});
    expect(git(fresh, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/sixtytwo-62');
    expect(git(repo, 'worktree', 'list', '--porcelain').split('\n')).not.toContain(
      `worktree ${dir}`,
    );
  });

  it('cuts the primary lane again when its directory is gone but git still has it registered', () => {
    const dir = lane(66);
    code(dir, 'fix/sixtysix-66');
    rmSync(dir, { recursive: true, force: true });
    const ctx = context(new FakeTracker(BOT, [fakeIssue(66)]), 'unused');
    expect(worktreeFor(ctx, 66)).toBe(dir);
    placeWork(ctx, issue(66), dir, () => {});
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/sixtysix-66');
  });

  it('keeps a tip the fetched branch lacks even when another remote ref still names it', () => {
    const dir = lane(68);
    code(dir, 'fix/sixtyeight-68');
    writeFileSync(join(dir, 'later.txt'), 'pushed elsewhere only\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'later');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/elsewhere-68');
    const later = git(dir, 'rev-parse', 'HEAD');
    const ctx = context(new FakeTracker(BOT, [fakeIssue(68)]), 'unused');
    placeWork(ctx, issue(68), lane(680), () => {});
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-68/${later.slice(0, 12)}`)).toBe(later);
  });

  it('keeps an unpushed revision when a redrive recovers a lane whose directory is gone', () => {
    const dir = lane(69);
    code(dir, 'fix/sixtynine-69');
    writeFileSync(join(dir, 'revision.txt'), 'never pushed\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'revision');
    const revision = git(dir, 'rev-parse', 'HEAD');
    rmSync(dir, { recursive: true, force: true });
    worktreeAtPullRequest(
      context(new FakeTracker(BOT, [fakeIssue(69)]), 'unused'),
      69,
      'fix/sixtynine-69',
    );
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-69/${revision.slice(0, 12)}`)).toBe(
      revision,
    );
  });

  it('releases an abandoned scratch lane holding the branch when a redrive cuts the absent primary lane, keeping its unpushed commit', () => {
    const sibling = join(repo, 'wt', 'issue-210-before');
    git(repo, 'worktree', 'add', '-q', '--detach', sibling, 'origin/main');
    const pushed = code(sibling, 'fix/seventyeight-210');
    writeFileSync(join(sibling, 'unpushed.txt'), 'only here\n');
    git(sibling, 'add', '.');
    git(sibling, 'commit', '-q', '-m', 'unpushed');
    const unpushed = git(sibling, 'rev-parse', 'HEAD');
    const dir = worktreeAtPullRequest(
      context(new FakeTracker(BOT, [fakeIssue(210)]), 'unused'),
      210,
      'fix/seventyeight-210',
    );
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/seventyeight-210');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(pushed);
    expect(git(sibling, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(sibling, 'rev-parse', 'HEAD')).toBe(unpushed);
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-210/${unpushed.slice(0, 12)}`)).toBe(
      unpushed,
    );
  });

  it("refuses a redrive whose lane path is a symlink to another issue's worktree, and drops no registration for it", () => {
    const other = lane(212);
    const link = join(repo, 'wt', 'issue-211');
    symlinkSync(other, link);
    try {
      expect(() =>
        worktreeAtPullRequest(
          context(new FakeTracker(BOT, [fakeIssue(211)]), 'unused'),
          211,
          'fix/ninetyfour-211',
        ),
      ).toThrow();
      expect(existsSync(join(other, 'a.txt'))).toBe(true);
      expect(git(repo, 'worktree', 'list', '--porcelain').split('\n')).toContain(
        `worktree ${other}`,
      );
    } finally {
      rmSync(link, { force: true });
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', other], { cwd: repo });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('refuses to reuse or reset a lane path that is a symlink to the main checkout, or a lane git has locked', () => {
    // A checkout of its own: before this guard, the reset detached it and deleted its branch.
    const main = join(scratch, 'main-213');
    const root = join(scratch, 'lanes-213');
    git(scratch, 'clone', '-q', join(scratch, 'origin.git'), main);
    try {
      writeFileSync(join(main, '.git', 'info', 'exclude'), 'build/\n');
      mkdirSync(join(main, 'build'));
      writeFileSync(join(main, 'build', 'out.txt'), 'ignored\n');
      mkdirSync(root);
      const link = join(root, 'issue-213');
      symlinkSync(main, link);
      const locked = join(root, 'issue-214');
      git(main, 'worktree', 'add', '-q', '--detach', locked, 'origin/main');
      git(main, 'worktree', 'lock', locked);
      mkdirSync(join(locked, 'build'));
      writeFileSync(join(locked, 'build', 'out.txt'), 'ignored\n');
      const ctx = context(new FakeTracker(BOT, [fakeIssue(213), fakeIssue(214)]), 'unused');
      ctx.repoRoot = main;
      ctx.project = { ...PROJECT, worktreeRoot: '../lanes-213' };
      expect(() => worktreeFor(ctx, 213)).toThrow(/cannot be reused/);
      expect(() => resetLane(ctx, 213, link)).toThrow(/refusing to reset/);
      expect(git(main, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
      expect(existsSync(join(main, 'build', 'out.txt'))).toBe(true);
      expect(() => worktreeFor(ctx, 214)).toThrow(/locked/);
      expect(() => resetLane(ctx, 214, locked)).toThrow(/locked/);
      expect(existsSync(join(locked, 'build', 'out.txt'))).toBe(true);
    } finally {
      rmSync(main, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps a detached commit whose only reference was the registration of a lane whose directory is gone', () => {
    const dir = lane(70);
    writeFileSync(join(dir, 'detached.txt'), 'on no branch\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'detached');
    const detached = git(dir, 'rev-parse', 'HEAD');
    rmSync(dir, { recursive: true, force: true });
    worktreeFor(context(new FakeTracker(BOT, [fakeIssue(70)]), 'unused'), 70);
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-70/${detached.slice(0, 12)}`)).toBe(
      detached,
    );
  });

  it('keeps a detached commit whose only other reference is a remote-tracking ref for a branch deleted upstream', () => {
    const dir = lane(73);
    writeFileSync(join(dir, 'detached.txt'), 'pushed, then deleted upstream\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'detached');
    const detached = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/gone-73');
    git(git(repo, 'remote', 'get-url', 'origin'), 'update-ref', '-d', 'refs/heads/gone-73');
    rmSync(dir, { recursive: true, force: true });
    worktreeFor(context(new FakeTracker(BOT, [fakeIssue(73)]), 'unused'), 73);
    git(repo, 'fetch', '-q', '--prune', 'origin');
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-73/${detached.slice(0, 12)}`)).toBe(
      detached,
    );
  });

  it('keeps a detached commit the cached base still names after the base was rewritten upstream', () => {
    const dir = lane(74);
    writeFileSync(join(dir, 'detached.txt'), 'on the base, then rewritten away\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'detached');
    const detached = git(dir, 'rev-parse', 'HEAD');
    const origin = git(repo, 'remote', 'get-url', 'origin');
    const before = git(origin, 'rev-parse', 'refs/heads/main');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    git(repo, 'fetch', '-q', 'origin');
    git(origin, 'update-ref', 'refs/heads/main', before);
    try {
      rmSync(dir, { recursive: true, force: true });
      worktreeFor(context(new FakeTracker(BOT, [fakeIssue(74)]), 'unused'), 74);
      expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-74/${detached.slice(0, 12)}`)).toBe(
        detached,
      );
    } finally {
      git(repo, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    }
  });

  it("refuses to hand out an issue's own lane while git has it locked", () => {
    const dir = lane(75);
    git(repo, 'worktree', 'lock', dir);
    try {
      expect(() =>
        worktreeFor(context(new FakeTracker(BOT, [fakeIssue(75)]), 'unused'), 75),
      ).toThrow('locked');
      expect(() =>
        worktreeAtPullRequest(
          context(new FakeTracker(BOT, [fakeIssue(75)]), 'unused'),
          75,
          'fix/x-75',
        ),
      ).toThrow('locked');
      expect(existsSync(dir)).toBe(true);
    } finally {
      git(repo, 'worktree', 'unlock', dir);
    }
  });

  it('keeps a path any of its registrations locks, even when an unlocked one is listed first', () => {
    const dir = lane(87);
    const at = canonicalPath(dir);
    const entry = (locked: boolean) => ({ dir: at, listed: at, head: null, branch: null, locked });
    expect(
      keepsOut(context(new FakeTracker(BOT), 'unused'), dir, [entry(false), entry(true)]),
    ).toBe(true);
    expect(keepsOut(context(new FakeTracker(BOT), 'unused'), dir, [entry(false)])).toBe(false);
  });

  it('sees the lock through a worktree root reached by a symlink', () => {
    const dir = lane(77);
    git(repo, 'worktree', 'lock', dir);
    const link = join(repo, 'wt-link');
    if (!existsSync(link)) symlinkSync(join(repo, 'wt'), link);
    const linked = Object.assign(context(new FakeTracker(BOT, [fakeIssue(77)]), 'unused'), {
      project: { ...PROJECT, worktreeRoot: 'wt-link' },
    });
    try {
      expect(() => worktreeFor(linked, 77)).toThrow('locked');
      expect(() => worktreeAtPullRequest(linked, 77, 'fix/x-77')).toThrow('locked');
      removeWorktree(linked, 77);
      expect(existsSync(dir)).toBe(true);
    } finally {
      git(repo, 'worktree', 'unlock', dir);
    }
  });

  it("refuses an issue's own lane path when it now holds another repository, and pushes nothing from it", () => {
    const dir = lane(93);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'fix/x-93');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'someone else');
    git(dir, 'remote', 'add', 'origin', git(repo, 'remote', 'get-url', 'origin'));
    const ctx = context(new FakeTracker(BOT, [fakeIssue(93)]), 'unused');
    expect(() => worktreeFor(ctx, 93)).toThrow('not verifiably');
    expect(() => worktreeAtPullRequest(ctx, 93, 'fix/x-93')).toThrow('not verifiably');
    expect(git(repo, 'ls-remote', '--heads', 'origin', 'refs/heads/fix/x-93')).toBe('');
  });

  it('leaves a scratch lane that holds a worktree git has locked, which removing it would delete', () => {
    const dir = join(repo, 'wt', 'issue-79-before');
    const inner = join(dir, 'held');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    git(repo, 'worktree', 'add', '-q', '--detach', inner, 'origin/main');
    git(repo, 'worktree', 'lock', inner);
    try {
      removeStrayWorktrees(context(new FakeTracker(BOT, [fakeIssue(79)]), 'unused'), 79);
      expect(existsSync(join(inner, 'a.txt'))).toBe(true);
    } finally {
      git(repo, 'worktree', 'unlock', inner);
    }
  });

  it("refuses an issue's lane path that is a link, and removes nothing through it", () => {
    const target = lane(97);
    const link = join(repo, 'wt', 'issue-96');
    rmSync(link, { recursive: true, force: true });
    symlinkSync(target, link);
    const ctx = context(new FakeTracker(BOT, [fakeIssue(96)]), 'unused');
    expect(() => worktreeFor(ctx, 96)).toThrow('a link');
    expect(removeWorktree(ctx, 96)).toBe(0);
    expect(existsSync(join(target, 'a.txt'))).toBe(true);
  });

  it('does not replace a lane for its pull request when the lane holds a locked worktree, ignored or not', () => {
    const dir = lane(101);
    const inner = join(dir, 'held-101');
    // Ignored, so the lane reads clean and reaches the replacement.
    writeFileSync(
      join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'),
      'held-101/\n',
      { flag: 'a' },
    );
    git(repo, 'worktree', 'add', '-q', '--detach', inner, 'origin/main');
    git(repo, 'worktree', 'lock', inner);
    try {
      const ctx = context(new FakeTracker(BOT, [fakeIssue(101)]), 'unused');
      expect(() => worktreeAtPullRequest(ctx, 101, 'main')).toThrow();
      expect(existsSync(join(inner, 'a.txt'))).toBe(true);
    } finally {
      git(repo, 'worktree', 'unlock', inner);
    }
  });

  it('refuses a worktree moved into a lane by hand, which keeps the registration and lock of where it was', () => {
    const from = join(repo, 'wt', 'moved-102');
    const dir = join(repo, 'wt', 'issue-102');
    git(repo, 'worktree', 'add', '-q', '--detach', from, 'origin/main');
    git(repo, 'worktree', 'lock', from);
    renameSync(from, dir);
    try {
      const ctx = context(new FakeTracker(BOT, [fakeIssue(102)]), 'unused');
      expect(() => worktreeFor(ctx, 102)).toThrow('not verifiably');
      expect(existsSync(join(dir, 'a.txt'))).toBe(true);
    } finally {
      renameSync(dir, from);
      git(repo, 'worktree', 'unlock', from);
    }
  });

  it("removes no worktree nested inside a lane, where a person's uncommitted work may be", () => {
    const dir = lane(103);
    const inner = join(dir, 'personal-103');
    writeFileSync(
      join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'),
      'personal-103/\n',
      { flag: 'a' },
    );
    git(repo, 'worktree', 'add', '-q', '--detach', inner, 'origin/main');
    writeFileSync(join(inner, 'draft.txt'), 'not committed\n');
    removeWorktree(context(new FakeTracker(BOT, [fakeIssue(103)]), 'unused'), 103);
    expect(existsSync(join(inner, 'draft.txt'))).toBe(true);
  });

  it('removes no lane holding a bare repository below it, ignored or not', () => {
    const dir = lane(230);
    const backup = join(dir, 'backup.git');
    writeFileSync(
      join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'),
      'backup.git/\n',
      { flag: 'a' },
    );
    git(scratch, 'init', '-q', '--bare', backup);
    try {
      expect(removeWorktree(context(new FakeTracker(BOT, [fakeIssue(230)]), 'unused'), 230)).toBe(
        0,
      );
      expect(existsSync(join(backup, 'HEAD'))).toBe(true);
    } finally {
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
      rmSync(dir, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it("removes no lane holding another repository's worktree in an ignored directory", () => {
    const dir = lane(231);
    const other = join(scratch, 'other-231');
    const inner = join(dir, 'vendor-231', 'other');
    writeFileSync(
      join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'),
      'vendor-231/\n',
      { flag: 'a' },
    );
    git(scratch, 'init', '-q', '-b', 'main', other);
    git(other, 'commit', '-q', '--allow-empty', '-m', 'another repository');
    git(other, 'worktree', 'add', '-q', '--detach', inner);
    writeFileSync(join(inner, 'draft.txt'), 'not committed\n');
    try {
      expect(removeWorktree(context(new FakeTracker(BOT, [fakeIssue(231)]), 'unused'), 231)).toBe(
        0,
      );
      expect(existsSync(join(inner, 'draft.txt'))).toBe(true);
    } finally {
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
      rmSync(dir, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('removes no lane whose own root is a bare repository, though its .git file still links it', () => {
    const dir = lane(233);
    const link = readFileSync(join(dir, '.git'), 'utf8');
    const bare = (...args: string[]) => git(scratch, '--git-dir', dir, ...args);
    const logged: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(233)]), 'unused');
    ctx.log = (line) => logged.push(line);
    git(scratch, 'init', '-q', '--bare', dir);
    bare('fetch', '-q', join(scratch, 'origin.git'), 'main:refs/heads/kept-233');
    try {
      // Git still finds the linked worktree here, by the `.git` file, so the lane proves its own.
      expect(readFileSync(join(dir, '.git'), 'utf8')).toBe(link);
      expect(git(dir, 'rev-parse', '--path-format=absolute', '--show-toplevel')).toBe(dir);
      expect(removeLane(ctx, 233, dir)).toBe(false);
      expect(logged.join('\n')).toContain('git directory');
      expect(readFileSync(join(dir, '.git'), 'utf8')).toBe(link);
      expect(bare('rev-parse', 'refs/heads/kept-233')).toBe(base);
      expect(bare('cat-file', '-t', base)).toBe('commit');
      expect(git(repo, 'worktree', 'list', '--porcelain').split('\n')).toContain(`worktree ${dir}`);
    } finally {
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
      rmSync(dir, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('resets no lane holding an ignored bare repository, or a worktree whose .git file dangles, which the clean would take', () => {
    const exclude = join(
      git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
      'info',
      'exclude',
    );
    writeFileSync(exclude, 'backup-235.git/\nvendor-236/\n', { flag: 'a' });
    const holdsBare = lane(235);
    const backup = join(holdsBare, 'backup-235.git');
    git(scratch, 'init', '-q', '--bare', backup);
    writeFileSync(join(holdsBare, 'scratch.txt'), 'a dead attempt left this\n');
    const holdsDangling = lane(236);
    const inner = join(holdsDangling, 'vendor-236', 'other');
    mkdirSync(inner, { recursive: true });
    writeFileSync(
      join(inner, '.git'),
      `gitdir: ${join(scratch, 'gone-236', 'worktrees', 'other')}\n`,
    );
    writeFileSync(join(inner, 'draft.txt'), 'not committed\n');
    const ctx = context(new FakeTracker(BOT, [fakeIssue(235), fakeIssue(236)]), 'unused');
    try {
      expect(() => resetLane(ctx, 235, holdsBare)).toThrow(
        `refusing to reset the lane for #235 at ${holdsBare}: it holds the checkout ${backup}`,
      );
      expect(existsSync(join(backup, 'HEAD'))).toBe(true);
      // Refused before anything ran: the dead attempt's scratch is still there for a person to read.
      expect(existsSync(join(holdsBare, 'scratch.txt'))).toBe(true);
      expect(() => resetLane(ctx, 236, holdsDangling)).toThrow(
        `refusing to reset the lane for #236 at ${holdsDangling}: it holds the checkout ${inner}`,
      );
      expect(existsSync(join(inner, 'draft.txt'))).toBe(true);
    } finally {
      for (const dir of [holdsBare, holdsDangling]) {
        Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
        rmSync(dir, { recursive: true, force: true });
      }
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('resets no lane whose own root is a bare repository, whose objects the clean would take', () => {
    const dir = lane(237);
    const bare = (...args: string[]) => git(scratch, '--git-dir', dir, ...args);
    git(scratch, 'init', '-q', '--bare', dir);
    bare('fetch', '-q', join(scratch, 'origin.git'), 'main:refs/heads/kept-237');
    try {
      expect(() =>
        resetLane(context(new FakeTracker(BOT, [fakeIssue(237)]), 'unused'), 237, dir),
      ).toThrow(/refusing to reset the lane for #237 .*its own root is a git directory/);
      expect(bare('rev-parse', 'refs/heads/kept-237')).toBe(base);
      expect(bare('cat-file', '-t', base)).toBe('commit');
    } finally {
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], { cwd: repo });
      rmSync(dir, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('removes an ordinary linked lane, registration and all', () => {
    const dir = lane(234);
    expect(removeLane(context(new FakeTracker(BOT, [fakeIssue(234)]), 'unused'), 234, dir)).toBe(
      true,
    );
    expect(existsSync(dir)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain').split('\n')).not.toContain(
      `worktree ${dir}`,
    );
  });

  it('drops neither of two registrations naming one missing scratch path, whose detached commits only they hold', () => {
    const first = join(repo, 'wt', 'issue-232-a');
    const second = join(repo, 'wt', 'issue-232-b');
    const away = [join(scratch, 'away-232-a'), join(scratch, 'away-232-b')];
    const heads: string[] = [];
    for (const dir of [first, second]) {
      git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
      git(dir, 'commit', '-q', '--allow-empty', '-m', `only in ${dir}`);
      heads.push(git(dir, 'rev-parse', 'HEAD'));
    }
    try {
      // The second moved onto the first's vacated path and repaired, then that directory moved away too.
      renameSync(first, away[0]);
      renameSync(second, first);
      // Its exit code also reports other tests' lanes; what matters is that both registrations now name the path.
      Bun.spawnSync(['git', 'worktree', 'repair', first], { cwd: repo });
      expect(
        git(repo, 'worktree', 'list', '--porcelain')
          .split('\n')
          .filter((line) => line === `worktree ${first}`),
      ).toHaveLength(2);
      renameSync(first, away[1]);
      removeStrayWorktrees(context(new FakeTracker(BOT, [fakeIssue(232)]), 'unused'), 232);
      const unreachable = git(repo, 'fsck', '--unreachable', '--no-reflogs');
      for (const head of heads) expect(unreachable).not.toContain(head);
    } finally {
      rmSync(away[0], { recursive: true, force: true });
      rmSync(away[1], { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it("refuses a lane whose .git points at the main checkout's git dir, sharing its HEAD and index", () => {
    const dir = join(repo, 'wt', 'issue-104');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const file of git(repo, 'ls-files').split('\n')) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), readFileSync(join(repo, file)));
    }
    writeFileSync(
      join(dir, '.git'),
      `gitdir: ${git(repo, 'rev-parse', '--path-format=absolute', '--git-dir')}\n`,
    );
    const ctx = context(new FakeTracker(BOT, [fakeIssue(104)]), 'unused');
    try {
      expect(() => worktreeFor(ctx, 104)).toThrow('not verifiably');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not remove a lane holding a locked worktree moved into it by hand, registered elsewhere', () => {
    const dir = lane(107);
    const from = join(repo, 'wt', 'personal-107');
    const into = join(dir, 'hidden-107', 'personal');
    writeFileSync(
      join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'),
      'hidden-107/\n',
      { flag: 'a' },
    );
    git(repo, 'worktree', 'add', '-q', '--detach', from, 'origin/main');
    git(repo, 'worktree', 'lock', from);
    writeFileSync(join(from, 'draft.txt'), 'not committed\n');
    mkdirSync(dirname(into), { recursive: true });
    renameSync(from, into);
    try {
      removeWorktree(context(new FakeTracker(BOT, [fakeIssue(107)]), 'unused'), 107);
      expect(existsSync(join(into, 'draft.txt'))).toBe(true);
    } finally {
      renameSync(into, from);
      git(repo, 'worktree', 'unlock', from);
    }
  });

  it('does not remove a lane holding a locked worktree registered inside it, even with its .git file lost', () => {
    const dir = lane(109);
    const inner = join(dir, 'held-109');
    writeFileSync(
      join(git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'),
      'held-109/\n',
      { flag: 'a' },
    );
    git(repo, 'worktree', 'add', '-q', '--detach', inner, 'origin/main');
    git(repo, 'worktree', 'lock', inner);
    const link = readFileSync(join(inner, '.git'));
    rmSync(join(inner, '.git'));
    writeFileSync(join(inner, 'draft.txt'), 'not committed\n');
    try {
      removeWorktree(context(new FakeTracker(BOT, [fakeIssue(109)]), 'unused'), 109);
      expect(existsSync(join(inner, 'draft.txt'))).toBe(true);
    } finally {
      writeFileSync(join(inner, '.git'), link);
      git(repo, 'worktree', 'unlock', inner);
    }
  });

  it('canonicalizes a directory removed by another lane mid-read, as one that was never there', () => {
    const dir = lane(111);
    const vanishing = (path: string) => {
      // Another lane removes the directory after it was seen, before it is resolved.
      if (path === dir) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      return realpathSync(path);
    };
    expect(canonicalPath(dir, vanishing)).toBe(join(realpathSync(dirname(dir)), 'issue-111'));
  });

  it('finds no checkout, rather than failing, where a file stands at the path git is run from', () => {
    const file = join(repo, 'wt', 'issue-112');
    writeFileSync(file, 'not a directory\n');
    try {
      expect(checkoutAt(file)).toBeNull();
    } finally {
      rmSync(file);
    }
  });

  it('keeps out a lane path that is a dangling link', () => {
    const dir = join(repo, 'wt', 'issue-113');
    symlinkSync(join(scratch, 'gone-113'), dir);
    try {
      expect(keepsOut(context(new FakeTracker(BOT, [fakeIssue(113)]), 'unused'), dir)).toBe(true);
    } finally {
      rmSync(dir);
    }
  });

  it('reads a lane it cannot list as holding a checkout, rather than failing the pass', () => {
    const dir = mkdtempSync(join(scratch, 'unreadable-'));
    chmodSync(dir, 0o000);
    try {
      expect(nestedCheckout(dir)).toBe(dir);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  it('leaves a scratch lane git refuses to remove, rather than deleting it by hand', () => {
    const dir = join(repo, 'wt', 'issue-78-before');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'git' && args[1] === 'worktree' && args[2] === 'remove')
        return {
          exitCode: 128,
          stdout: Buffer.from(''),
          stderr: Buffer.from('fatal: cannot remove a locked working tree'),
        };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      removeStrayWorktrees(context(new FakeTracker(BOT, [fakeIssue(78)]), 'unused'), 78);
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(dir)).toBe(true);
  });

  it('keeps the detached commit of a lane whose directory is gone under a rescue ref before removal drops its registration', () => {
    const dir = lane(240);
    git(dir, 'commit', '-q', '--allow-empty', '-m', `only in ${dir}`);
    const detached = git(dir, 'rev-parse', 'HEAD');
    rmSync(dir, { recursive: true, force: true });
    expect(removeLane(context(new FakeTracker(BOT, [fakeIssue(240)]), 'unused'), 240, dir)).toBe(
      true,
    );
    expect(git(repo, 'worktree', 'list', '--porcelain').split('\n')).not.toContain(
      `worktree ${dir}`,
    );
    expect(git(repo, 'rev-parse', `refs/loop/rescued/issue-240/${detached.slice(0, 12)}`)).toBe(
      detached,
    );
  });

  it('keeps the registration of a lane whose directory is gone when its detached commit cannot be written to a rescue ref', () => {
    const dir = lane(241);
    git(dir, 'commit', '-q', '--allow-empty', '-m', `only in ${dir}`);
    const detached = git(dir, 'rev-parse', 'HEAD');
    rmSync(dir, { recursive: true, force: true });
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'git' && args[1] === 'update-ref')
        return {
          exitCode: 128,
          stdout: Buffer.from(''),
          stderr: Buffer.from('fatal: update_ref failed: No space left on device'),
        };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      expect(removeLane(context(new FakeTracker(BOT, [fakeIssue(241)]), 'unused'), 241, dir)).toBe(
        false,
      );
      spy.mockRestore();
      const registered = git(repo, 'worktree', 'list', '--porcelain').split('\n');
      expect(registered).toContain(`worktree ${dir}`);
      expect(registered).toContain(`HEAD ${detached}`);
      expect(git(repo, 'for-each-ref', 'refs/loop/rescued/issue-241/')).toBe('');
    } finally {
      spy.mockRestore();
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('removes a lane whose directory is gone without a rescue ref when a branch already holds its commit', () => {
    const dir = lane(242);
    const held = code(dir, 'fix/held-242', false);
    git(dir, 'checkout', '-q', '--detach');
    rmSync(dir, { recursive: true, force: true });
    expect(removeLane(context(new FakeTracker(BOT, [fakeIssue(242)]), 'unused'), 242, dir)).toBe(
      true,
    );
    expect(git(repo, 'worktree', 'list', '--porcelain').split('\n')).not.toContain(
      `worktree ${dir}`,
    );
    expect(git(repo, 'rev-parse', 'refs/heads/fix/held-242')).toBe(held);
    expect(git(repo, 'for-each-ref', 'refs/loop/rescued/issue-242/')).toBe('');
  });

  it('leaves a locked lane whose directory is gone registered, writing no rescue ref for it', () => {
    const dir = lane(243);
    git(dir, 'commit', '-q', '--allow-empty', '-m', `only in ${dir}`);
    const detached = git(dir, 'rev-parse', 'HEAD');
    git(repo, 'worktree', 'lock', dir);
    rmSync(dir, { recursive: true, force: true });
    try {
      expect(removeLane(context(new FakeTracker(BOT, [fakeIssue(243)]), 'unused'), 243, dir)).toBe(
        false,
      );
      const registered = git(repo, 'worktree', 'list', '--porcelain').split('\n');
      expect(registered).toContain(`worktree ${dir}`);
      expect(registered).toContain(`HEAD ${detached}`);
      expect(git(repo, 'for-each-ref', 'refs/loop/rescued/issue-243/')).toBe('');
    } finally {
      git(repo, 'worktree', 'unlock', dir);
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it("leaves an issue's scratch lane that another issue has in flight when cleaning up", () => {
    const dir = join(repo, 'wt', 'issue-76-before');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    inFlight.set(98, { dir, busy: true });
    try {
      removeStrayWorktrees(context(new FakeTracker(BOT, [fakeIssue(76)]), 'unused'), 76);
      expect(existsSync(dir)).toBe(true);
    } finally {
      inFlight.delete(98);
    }
  });

  it('gives a lane one owner: an issue- prefix first, else its one number, else nobody', () => {
    const ctx = context(new FakeTracker(BOT), 'unused');
    const at = (name: string) => laneOwner(ctx, join(repo, 'wt', name));
    expect(at('issue-71-before-72')).toBe(71);
    expect(at('before-72')).toBe(72);
    expect(at('before-72-node-20')).toBeNull();
    expect(at('evidence')).toBeNull();
    expect(at('release-0072')).toBeNull();
    expect(at('issue-072')).toBeNull();
    expect(laneOwner(ctx, join(repo, 'elsewhere-72'))).toBeNull();
    // A worktree root of '..' with a numbered repository name: the main checkout is still nobody's lane.
    const sibling = {
      repoRoot: '/src/app-18',
      project: { ...PROJECT, worktreeRoot: '..' },
    } as Context;
    expect(laneOwner(sibling, '/src/app-18')).toBeNull();
    expect(laneOwner(sibling, '/src/issue-18')).toBe(18);
  });

  it("refuses another issue's scratch lane holding this issue's branch, and cleanup leaves it to its owner", () => {
    const dir = join(repo, 'wt', 'issue-71-before-72');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    code(dir, 'fix/seventytwo-72');
    const ctx = context(new FakeTracker(BOT, [fakeIssue(72)]), 'unused');
    expect(() => placeWork(ctx, issue(72), worktreeFor(ctx, 72), () => {})).toThrow(dir);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/seventytwo-72');
    removeStrayWorktrees(ctx, 72);
    expect(existsSync(dir)).toBe(true);
  });

  it('refuses a registered path that now holds another repository, and cleanup leaves that repository alone', () => {
    const dir = join(repo, 'wt', 'issue-67-before');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    code(dir, 'fix/sixtyseven-67');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'someone else');
    const ctx = context(new FakeTracker(BOT, [fakeIssue(67)]), 'unused');
    expect(() => placeWork(ctx, issue(67), worktreeFor(ctx, 67), () => {})).toThrow(dir);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    removeStrayWorktrees(ctx, 67);
    expect(existsSync(join(dir, '.git'))).toBe(true);
  });

  it("refuses a holder git has locked, one in flight in this run, and one under the root that is not this issue's", () => {
    const locked = lane(63);
    code(locked, 'fix/sixtythree-63');
    git(repo, 'worktree', 'lock', locked);
    expect(() =>
      placeWork(
        context(new FakeTracker(BOT, [fakeIssue(63)]), 'unused'),
        issue(63),
        lane(630),
        () => {},
      ),
    ).toThrow(locked);
    expect(git(locked, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/sixtythree-63');
    // Retiring the issue's lanes passes over the locked one, rather than deleting what git would not remove.
    removeWorktree(context(new FakeTracker(BOT, [fakeIssue(63)]), 'unused'), 63);
    expect(git(locked, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/sixtythree-63');
    git(repo, 'worktree', 'unlock', locked);

    const busy = lane(64);
    code(busy, 'fix/sixtyfour-64');
    inFlight.set(99, { dir: busy, busy: true });
    try {
      expect(() =>
        placeWork(
          context(new FakeTracker(BOT, [fakeIssue(64)]), 'unused'),
          issue(64),
          lane(640),
          () => {},
        ),
      ).toThrow(busy);
      expect(git(busy, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/sixtyfour-64');
    } finally {
      inFlight.delete(99);
    }

    const personal = join(repo, 'wt', 'personal');
    git(repo, 'worktree', 'add', '-q', '--detach', personal, 'origin/main');
    code(personal, 'fix/sixtyfive-65');
    expect(() =>
      placeWork(
        context(new FakeTracker(BOT, [fakeIssue(65)]), 'unused'),
        issue(65),
        lane(650),
        () => {},
      ),
    ).toThrow(personal);
    expect(git(personal, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/sixtyfive-65');
  });

  it("leaves a person's worktree outside the loop's root alone, and refuses to take its branch", () => {
    const mine = join(scratch, 'my-checkout-19');
    git(repo, 'worktree', 'add', '-q', '--detach', mine, 'origin/main');
    code(mine, 'fix/nineteen-19');
    expect(() =>
      placeWork(
        context(new FakeTracker(BOT, [fakeIssue(19)]), 'unused'),
        issue(19),
        lane(190),
        () => {},
      ),
    ).toThrow(mine);
    expect(git(mine, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/nineteen-19');
  });

  it('starts from the base when the announced commit is already in the base', () => {
    const dir = lane(16);
    const sha = code(dir, 'fix/sixteen-16');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    const io = new FakeTracker(BOT, [fakeIssue(16)]);
    io.comment(
      16,
      BOT,
      codedComment(
        'run-1',
        { branch: 'fix/sixteen-16', sha, gated: sha, touches: [], maker: 'openai' },
        'h',
      ),
    );
    expect(placeWork(context(io, 'unused'), issue(16), lane(160), () => {})).toEqual({
      kind: 'code',
      brief: { kind: 'first' },
    });
  });

  it('proves, after a seam catch-up, the head the catch-up announced', () => {
    const dir = lane(17);
    const coded = code(dir, 'fix/seventeen-17');
    // The driver's catch-up at the seam: a merge pushed onto the coder's commit, then announced.
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'Merge the base');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/fix/seventeen-17');
    const merged = git(dir, 'rev-parse', 'HEAD');
    const io = new FakeTracker(BOT, [fakeIssue(17)]);
    io.comment(
      17,
      BOT,
      codedComment(
        'run-1',
        { branch: 'fix/seventeen-17', sha: coded, gated: coded, touches: [], maker: 'openai' },
        'h',
      ),
    );
    io.comment(
      17,
      BOT,
      codedComment(
        'run-1',
        { branch: 'fix/seventeen-17', sha: merged, gated: coded, touches: [], maker: 'openai' },
        'h',
      ),
    );
    expect(placeWork(context(io, 'unused'), issue(17), lane(170), () => {})).toMatchObject({
      kind: 'prove',
      sha: merged,
      coded: { gated: coded },
    });
  });
});

describe('a detached commit only a stale remote-tracking ref still names', () => {
  /**
   * A commit on no branch, pushed from the lane and then deleted upstream by a second clone: the
   * lane's HEAD and a remote-tracking ref nothing upstream backs are all that name it.
   */
  function staleTip(dir: string, name: string): string {
    writeFileSync(join(dir, 'detached.txt'), `${name}\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'detached');
    const sha = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${name}`);
    const second = join(scratch, `second-${name}`);
    git(scratch, 'clone', '-q', join(scratch, 'origin.git'), second);
    git(second, 'push', '-q', 'origin', '--delete', name);
    rmSync(second, { recursive: true, force: true });
    expect(git(repo, 'rev-parse', `refs/remotes/origin/${name}`)).toBe(sha);
    expect(git(dir, 'rev-list', '--count', 'HEAD', '--not', '--remotes')).toBe('0');
    return sha;
  }
  /** Drops the tracking refs nothing upstream backs, then names every ref still containing a commit. */
  function holdersAfterPrune(sha: string): string[] {
    git(repo, 'remote', 'prune', 'origin');
    return git(repo, 'for-each-ref', '--contains', sha, '--format=%(refname)')
      .split('\n')
      .filter(Boolean);
  }
  const rescued = (n: number, sha: string) => `refs/loop/rescued/issue-${n}/${sha.slice(0, 12)}`;
  const rescues = (n: number) => git(repo, 'for-each-ref', `refs/loop/rescued/issue-${n}/`);
  const pullRequestBranch = (branch: string) =>
    git(repo, 'push', '-q', 'origin', `origin/main:refs/heads/${branch}`);
  /** Makes every write of a rescue ref fail the way a refused ref update does, while `run` runs. */
  function withRescueRefused(run: () => void): void {
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (
        args[0] === 'git' &&
        args[1] === 'update-ref' &&
        args[2]?.startsWith('refs/loop/rescued/')
      )
        return {
          exitCode: 128,
          stdout: Buffer.from(''),
          stderr: Buffer.from('fatal: update_ref failed'),
        };
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      run();
    } finally {
      spy.mockRestore();
    }
  }

  it('is kept under a rescue ref before a redrive replaces the lane, and outlives the prune', () => {
    const dir = lane(301);
    const sha = staleTip(dir, 'gone-301');
    pullRequestBranch('fix/x-301');
    const out = worktreeAtPullRequest(
      context(new FakeTracker(BOT, [fakeIssue(301)]), 'unused'),
      301,
      'fix/x-301',
    );
    expect(git(out, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/x-301');
    expect(git(out, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'origin/fix/x-301'));
    expect(holdersAfterPrune(sha)).toEqual([rescued(301, sha)]);
    expect(git(repo, 'rev-parse', rescued(301, sha))).toBe(sha);
  });

  it('is kept under a rescue ref before a retry resets the lane, and outlives the prune', () => {
    const dir = lane(302);
    const sha = staleTip(dir, 'gone-302');
    resetLane(context(new FakeTracker(BOT, [fakeIssue(302)]), 'unused'), 302, dir);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'origin/main'));
    expect(holdersAfterPrune(sha)).toEqual([rescued(302, sha)]);
    expect(git(repo, 'rev-parse', rescued(302, sha))).toBe(sha);
  });

  it('stops the redrive, leaving the lane on the commit, when the rescue ref cannot be written', () => {
    const dir = lane(303);
    const sha = staleTip(dir, 'gone-303');
    pullRequestBranch('fix/x-303');
    withRescueRefused(() =>
      expect(() =>
        worktreeAtPullRequest(
          context(new FakeTracker(BOT, [fakeIssue(303)]), 'unused'),
          303,
          'fix/x-303',
        ),
      ).toThrow('update_ref failed'),
    );
    expect(holdersAfterPrune(sha)).toEqual([]);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`HEAD ${sha}`);
  });

  it('stops the retry, leaving the lane unreset on the commit, when the rescue ref cannot be written', () => {
    const dir = lane(304);
    const sha = staleTip(dir, 'gone-304');
    const lines: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(304)]), 'unused');
    ctx.log = (line: string) => lines.push(line);
    withRescueRefused(() =>
      expect(() => resetLane(ctx, 304, dir)).toThrow(
        /is detached on .*so no retry starts in it: .*update_ref failed/s,
      ),
    );
    expect(lines.join('\n')).toContain('could not reset the lane');
    expect(holdersAfterPrune(sha)).toEqual([]);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(existsSync(join(dir, 'detached.txt'))).toBe(true);
  });

  it('rescues nothing for a lane detached at the base: an ordinary redrive and an ordinary retry go on as before', () => {
    lane(305);
    pullRequestBranch('fix/x-305');
    const out = worktreeAtPullRequest(
      context(new FakeTracker(BOT, [fakeIssue(305)]), 'unused'),
      305,
      'fix/x-305',
    );
    expect(git(out, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/x-305');
    expect(git(out, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'origin/fix/x-305'));
    expect(rescues(305)).toBe('');

    const dir = lane(306);
    writeFileSync(join(dir, 'scratch.txt'), 'a dead attempt left this\n');
    resetLane(context(new FakeTracker(BOT, [fakeIssue(306)]), 'unused'), 306, dir);
    expect(existsSync(join(dir, 'scratch.txt'))).toBe(false);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'origin/main'));
    expect(rescues(306)).toBe('');
  });

  /**
   * Makes git itself refuse this issue's rescue refs while `run` runs: a ref sits where their
   * directory would be, so `git update-ref` fails with `cannot lock ref`. Only the backoff between
   * the retries that message earns is skipped, and a `gh` read is answered here, never by GitHub.
   */
  async function withRescueBlocked(n: number, run: () => unknown, gh = ''): Promise<void> {
    const blocker = `refs/loop/rescued/issue-${n}`;
    git(repo, 'update-ref', blocker, base);
    const original = Bun.spawnSync;
    const spawn = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) =>
      args[0] === 'gh'
        ? { exitCode: 0, stdout: Buffer.from(gh), stderr: Buffer.from('') }
        : original(args, opts as Parameters<typeof Bun.spawnSync>[1])) as typeof Bun.spawnSync);
    const sleep = spyOn(Bun, 'sleepSync').mockImplementation(() => {});
    try {
      await run();
    } finally {
      spawn.mockRestore();
      sleep.mockRestore();
      git(repo, 'update-ref', '-d', blocker);
    }
  }

  it('keeps the lane through the cleanup of a redrive whose rescue ref git refused to write', async () => {
    const dir = lane(307);
    const sha = staleTip(dir, 'gone-307');
    pullRequestBranch('fix/x-307');
    const lines: string[] = [];
    // The fake tracker holds issues alone, so the one write to the pull request is taken here.
    const io = new FakeTracker(BOT, [fakeIssue(307)]);
    const write = io.write.bind(io);
    const pullWrites: string[] = [];
    io.write = (op) => (op.argv[1] === 'pr' ? void pullWrites.push(op.description) : write(op));
    const ctx = context(io, 'unused');
    ctx.log = (line: string) => lines.push(line);
    let outcome: Awaited<ReturnType<typeof redriveIssue>> | undefined;
    await withRescueBlocked(307, async () => {
      outcome = await redriveIssue(
        ctx,
        { number: 307, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [] },
        { number: 9307, branch: 'fix/x-307' },
        'the objection',
      );
    });
    // The failure was recorded, so the redrive went on to retire the lane: a failure that cannot be
    // recorded keeps the lane by another rule, and would prove nothing here.
    expect(outcome?.outcome).toBe('dlq');
    expect(outcome?.reason).toContain('cannot lock ref');
    expect(pullWrites).toEqual(['label PR #9307 loop/dlq: review']);
    expect(lines.join('\n')).not.toContain('could not record the failure');
    expect(lines.join('\n')).toContain('keeping the lane: its detached HEAD');
    expect(holdersAfterPrune(sha)).toEqual([]);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`HEAD ${sha}`);
  });

  it('is kept under a rescue ref before a finished lane is retired, and outlives the prune', () => {
    const dir = lane(308);
    const sha = staleTip(dir, 'gone-308');
    const lines: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(308)]), 'unused');
    expect(retireLane(ctx, 308, (line) => lines.push(line))).toBe(1);
    expect(existsSync(dir)).toBe(false);
    expect(holdersAfterPrune(sha)).toEqual([rescued(308, sha)]);
    expect(git(repo, 'rev-parse', rescued(308, sha))).toBe(sha);
  });

  it('keeps a lane a refused reset left on the commit when retiring it cannot write the rescue ref either', async () => {
    const dir = lane(309);
    const sha = staleTip(dir, 'gone-309');
    const lines: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(309)]), 'unused');
    ctx.log = (line: string) => lines.push(line);
    await withRescueBlocked(309, () => {
      expect(() => resetLane(ctx, 309, dir)).toThrow(
        /so no retry starts in it: .*cannot lock ref/s,
      );
      expect(retireLane(ctx, 309, (line) => lines.push(line))).toBe(0);
    });
    expect(lines.join('\n')).toContain('could not reset the lane');
    expect(lines.join('\n')).toContain('keeping the lane: its detached HEAD');
    expect(holdersAfterPrune(sha)).toEqual([]);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`HEAD ${sha}`);
  });

  it('starts no second attempt after an upstream refusal when git refuses the rescue ref, and keeps the lane through the cleanup', async () => {
    const dir = lane(312);
    const sha = staleTip(dir, 'gone-312');
    // The coder's one turn: it counts itself, then fails the way an upstream refusal does.
    const answer = answerFile('retry-312', { issue: 312, verdict: 'failed', reason: 'unused' });
    const turns = join(scratch, 'turns-312');
    writeFileSync(
      answer.replace(/\.json$/, '.coder.sh'),
      `echo turn >> '${turns}'\necho "service unavailable"\nexit 1\n`,
    );
    const lines: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(312)]), answer);
    ctx.log = (line: string) => lines.push(line);
    let outcome: Awaited<ReturnType<typeof fixIssue>> | undefined;
    // The one `gh` read on this route is the open pull request list, answered here as empty.
    await withRescueBlocked(
      312,
      async () => {
        outcome = await fixIssue(ctx, {
          number: 312,
          title: 't',
          createdAt: '2026-09-01T00:00:00Z',
          labels: [],
        });
      },
      '[]',
    );
    const said = lines.join('\n');
    // The refusal was read as retryable and the reset ran: without both, one turn proves nothing.
    expect(said).toContain('coder hit an upstream refusal ("service unavailable"); retrying once');
    expect(said).toContain('could not reset the lane before retrying');
    expect(readFileSync(turns, 'utf8')).toBe('turn\n');
    expect(lines.filter((line) => line.includes('running coder on #312'))).toHaveLength(1);
    // The throw was recorded as a failed attempt, so the cleanup ran and chose to keep the lane.
    expect(outcome?.outcome).toBe('failed');
    expect(outcome?.reason).toContain('so no retry starts in it');
    expect(outcome?.reason).toContain('cannot lock ref');
    expect(said).not.toContain('could not record the failure');
    expect(said).toContain('keeping the lane: its detached HEAD');
    // No ref holds the commit once the stale one is pruned; the lane's HEAD still does, and that is
    // enough for git to keep the object through a collection with no reflog to lean on.
    expect(holdersAfterPrune(sha)).toEqual([]);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`HEAD ${sha}`);
    git(repo, 'reflog', 'expire', '--expire=now', '--all');
    git(repo, 'gc', '-q', '--prune=now');
    expect(git(repo, 'cat-file', '-t', sha)).toBe('commit');
  }, 30_000);

  it('retires a lane detached at the base, or on a branch a stale ref names, with no rescue ref', () => {
    const atBase = lane(310);
    const ctx = context(new FakeTracker(BOT, [fakeIssue(310)]), 'unused');
    expect(retireLane(ctx, 310, () => {})).toBe(1);
    expect(existsSync(atBase)).toBe(false);
    expect(rescues(310)).toBe('');

    const onBranch = lane(311);
    git(onBranch, 'switch', '-q', '-c', 'fix/x-311');
    staleTip(onBranch, 'gone-311');
    expect(retireLane(ctx, 311, () => {})).toBe(1);
    expect(existsSync(onBranch)).toBe(false);
    expect(rescues(311)).toBe('');
  });
});

describe("cleanup deletes a directory only once it is proven the issue's own worktree", () => {
  it('never deletes the main checkout when a worktree root of .. makes it the lane path', () => {
    const main = join(scratch, 'parent-18', 'issue-18');
    mkdirSync(dirname(main), { recursive: true });
    git(scratch, 'clone', '-q', join(scratch, 'origin.git'), main);
    const ctx = context(new FakeTracker(BOT, [fakeIssue(18)]), 'unused');
    ctx.repoRoot = main;
    ctx.project = { ...PROJECT, worktreeRoot: '..' };
    try {
      removeWorktree(ctx, 18);
    } finally {
      expect(existsSync(join(main, '.git'))).toBe(true);
      expect(existsSync(join(main, 'a.txt'))).toBe(true);
    }
  });

  it('leaves a locked lane under a symlinked worktree root, which git lists by its real path', () => {
    const real = join(scratch, 'real-lanes');
    mkdirSync(real, { recursive: true });
    symlinkSync(real, join(scratch, 'linked-lanes'));
    const dir = join(scratch, 'linked-lanes', 'issue-215');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    git(repo, 'worktree', 'lock', dir);
    const ctx = context(new FakeTracker(BOT, [fakeIssue(215)]), 'unused');
    ctx.project = { ...PROJECT, worktreeRoot: '../linked-lanes' };
    removeWorktree(ctx, 215);
    expect(existsSync(join(real, 'issue-215', 'a.txt'))).toBe(true);
    git(repo, 'worktree', 'unlock', dir);
  });

  it('leaves a bare repository put where a registered scratch lane was, though git finds no checkout there', () => {
    const dir = join(repo, 'wt', 'issue-216-before');
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    rmSync(dir, { recursive: true, force: true });
    git(scratch, 'init', '-q', '--bare', dir);
    removeWorktree(context(new FakeTracker(BOT, [fakeIssue(216)]), 'unused'), 216);
    expect(existsSync(join(dir, 'HEAD'))).toBe(true);
  });

  it('keeps a locked lane that a stale, unlocked registration also resolves to through a symlink', () => {
    const locked = join(repo, 'wt', 'issue-217-b');
    const stale = join(repo, 'wt', 'issue-217-a');
    git(repo, 'worktree', 'add', '-q', '--detach', locked, 'origin/main');
    git(repo, 'worktree', 'lock', locked);
    git(repo, 'worktree', 'add', '-q', '--detach', stale, 'origin/main');
    rmSync(stale, { recursive: true, force: true });
    symlinkSync(locked, stale);
    try {
      removeWorktree(context(new FakeTracker(BOT, [fakeIssue(217)]), 'unused'), 217);
      expect(existsSync(join(locked, 'a.txt'))).toBe(true);
    } finally {
      rmSync(stale, { force: true });
      Bun.spawnSync(['git', 'worktree', 'unlock', locked], { cwd: repo });
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', locked], { cwd: repo });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('keeps a lane that another worktree lies inside, which git would remove along with it', () => {
    const outer = lane(218);
    const nested = join(outer, 'issue-219');
    git(repo, 'worktree', 'add', '-q', '--detach', nested, 'origin/main');
    git(repo, 'worktree', 'lock', nested);
    try {
      removeWorktree(context(new FakeTracker(BOT, [fakeIssue(218)]), 'unused'), 218);
      expect(existsSync(join(nested, 'a.txt'))).toBe(true);
    } finally {
      Bun.spawnSync(['git', 'worktree', 'unlock', nested], { cwd: repo });
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', nested], { cwd: repo });
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', outer], { cwd: repo });
      rmSync(outer, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it("gives a worktree nested in another issue's scratch lane to no issue, so retiring that issue keeps it", () => {
    const outer = join(repo, 'wt', 'issue-220-before');
    const nested = join(outer, 'issue-221');
    git(repo, 'worktree', 'add', '-q', '--detach', outer, 'origin/main');
    git(repo, 'worktree', 'add', '-q', '--detach', nested, 'origin/main');
    try {
      removeWorktree(context(new FakeTracker(BOT, [fakeIssue(220)]), 'unused'), 220);
      expect(existsSync(join(nested, 'a.txt'))).toBe(true);
    } finally {
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', nested], { cwd: repo });
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', outer], { cwd: repo });
      rmSync(outer, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });

  it('keeps a locked worktree moved into the directory of a stale registration, which a redrive of that issue would delete', () => {
    const stale = join(repo, 'wt', 'issue-222');
    const moved = join(repo, 'wt', 'issue-223');
    git(repo, 'worktree', 'add', '-q', '--detach', stale, 'origin/main');
    rmSync(stale, { recursive: true, force: true });
    git(repo, 'worktree', 'add', '-q', '--detach', moved, 'origin/main');
    git(repo, 'worktree', 'lock', moved);
    renameSync(moved, stale);
    try {
      expect(() =>
        worktreeAtPullRequest(
          context(new FakeTracker(BOT, [fakeIssue(222)]), 'unused'),
          222,
          'fix/onehundredsix-222',
        ),
      ).toThrow();
      expect(existsSync(join(stale, 'a.txt'))).toBe(true);
    } finally {
      if (existsSync(stale) && !existsSync(moved)) renameSync(stale, moved);
      Bun.spawnSync(['git', 'worktree', 'unlock', moved], { cwd: repo });
      Bun.spawnSync(['git', 'worktree', 'remove', '--force', moved], { cwd: repo });
      rmSync(moved, { recursive: true, force: true });
      rmSync(stale, { recursive: true, force: true });
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: repo });
    }
  });
});

describe('the lock the loop holds on a lane it is working', () => {
  /** The lock line git prints for a lane, or null when it has none. */
  const lockOf = (dir: string) =>
    git(repo, 'worktree', 'list', '--porcelain')
      .split('\n\n')
      .find((block) => block.split('\n')[0] === `worktree ${dir}`)
      ?.split('\n')
      .find((line) => line === 'locked' || line.startsWith('locked ')) ?? null;
  const run = (n: number, runId?: string, lines: string[] = []) => {
    const ctx = context(new FakeTracker(BOT, [fakeIssue(n)]), 'unused');
    if (runId) ctx.runId = runId;
    ctx.log = (line: string) => lines.push(line);
    return ctx;
  };
  /** A run of this host whose process is gone: it names the pid of a child that has exited. */
  const deadRun = async () => {
    const child = Bun.spawn(['true']);
    await child.exited;
    return `${hostname()}-${child.pid}-1`;
  };

  it('locks the lane under a reason naming the run, which keeps that run out of nothing and makes a second lock fail', () => {
    const dir = lane(401);
    const ctx = run(401);
    lockLane(ctx, dir);
    expect(lockOf(dir)).toBe(`locked loop ${ctx.runId}`);
    expect(keepsOut(ctx, dir)).toBe(false);
    writeFileSync(join(dir, 'scratch.txt'), 'a dead attempt left this\n');
    resetLane(ctx, 401, dir);
    expect(existsSync(join(dir, 'scratch.txt'))).toBe(false);
    // What a person who locks the lane now is told: git refuses, and names the run holding it.
    expect(() => git(repo, 'worktree', 'lock', dir)).toThrow(
      `is already locked, reason: loop ${ctx.runId}`,
    );
    // Held already: no second lock is asked for, so nothing throws.
    lockLane(ctx, dir);
    unlockLane(ctx, dir);
    expect(lockOf(dir)).toBeNull();
  });

  it("neither takes nor releases a person's lock, under any reason or none", () => {
    const dir = lane(402);
    const ctx = run(402);
    for (const reason of [[], ['--reason', 'on a removable disk'], ['--reason', 'loop']]) {
      git(repo, 'worktree', 'lock', ...reason, dir);
      const held = lockOf(dir);
      expect(() => lockLane(ctx, dir)).toThrow('git has it locked');
      unlockLane(ctx, dir);
      expect(lockOf(dir)).toBe(held);
      expect(keepsOut(ctx, dir)).toBe(true);
      expect(removeLane(ctx, 402, dir)).toBe(false);
      git(repo, 'worktree', 'unlock', dir);
    }
  });

  it('leaves a lane another run holds, one alive on this host or one on a host it cannot read', () => {
    const dir = lane(403);
    const lines: string[] = [];
    const ctx = run(403, undefined, lines);
    // Another run of this host whose process is alive: this one's pid, another start.
    const other = run(403, `${hostname()}-${process.pid}-1`);
    lockLane(other, dir);
    expect(keepsOut(ctx, dir)).toBe(true);
    expect(lines.join('\n')).toContain(`git has it locked for another run (${other.runId})`);
    expect(() => lockLane(ctx, dir)).toThrow(`locked for another run (${other.runId})`);
    unlockLane(ctx, dir);
    expect(removeLane(ctx, 403, dir)).toBe(false);
    expect(lockOf(dir)).toBe(`locked loop ${other.runId}`);
    unlockLane(other, dir);
    expect(lockOf(dir)).toBeNull();

    git(repo, 'worktree', 'lock', '--reason', 'loop some-other-host-1-1', dir);
    expect(keepsOut(ctx, dir)).toBe(true);
    expect(() => lockLane(ctx, dir)).toThrow('locked for another run (some-other-host-1-1)');
    git(repo, 'worktree', 'unlock', dir);
  });

  it('reclaims the lock a dead run of this host left on a lane', async () => {
    const dir = lane(404);
    const dead = await deadRun();
    git(repo, 'worktree', 'lock', '--reason', `loop ${dead}`, dir);
    const lines: string[] = [];
    const ctx = run(404, undefined, lines);
    expect(keepsOut(ctx, dir)).toBe(false);
    lockLane(ctx, dir);
    expect(lockOf(dir)).toBe(`locked loop ${ctx.runId}`);
    expect(lines.join('\n')).toContain(`the lock a dead run left on it (loop ${dead})`);
    unlockLane(ctx, dir);
    expect(lockOf(dir)).toBeNull();
  });

  it("releases its own lock, or a dead run's, immediately before git removes the lane", async () => {
    const own = lane(405);
    const ctx = run(405);
    lockLane(ctx, own);
    const asked: string[] = [];
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'git' && args[1] === 'worktree' && args[2] !== 'list') asked.push(args[2]);
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      expect(removeLane(ctx, 405, own)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(asked).toEqual(['unlock', 'remove']);
    expect(existsSync(own)).toBe(false);

    // What a crashed run leaves: its lane, still locked. The next run's cleanup retires it.
    const orphan = lane(406);
    git(repo, 'worktree', 'lock', '--reason', `loop ${await deadRun()}`, orphan);
    expect(retireLane(run(406), 406, () => {})).toBe(1);
    expect(existsSync(orphan)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(`worktree ${orphan}\n`);
  });

  it("cuts a lane again where a dead run's locked registration outlived its directory", async () => {
    const dir = lane(407);
    git(repo, 'worktree', 'lock', '--reason', `loop ${await deadRun()}`, dir);
    rmSync(dir, { recursive: true, force: true });
    expect(worktreeFor(run(407), 407)).toBe(dir);
    expect(existsSync(join(dir, 'a.txt'))).toBe(true);
    expect(lockOf(dir)).toBeNull();
  });

  it('releases every lock the process still holds, for a stop that exits before its lanes unwind', () => {
    releaseLaneLocks();
    const first = lane(408);
    const second = lane(409);
    const ctx = run(408);
    lockLane(ctx, first);
    lockLane(ctx, second);
    expect(releaseLaneLocks()).toBe(2);
    expect(lockOf(first)).toBeNull();
    expect(lockOf(second)).toBeNull();
    expect(releaseLaneLocks()).toBe(0);
  });

  it('holds the lock while an agent works the lane, and lets go of a lane it keeps', async () => {
    const dir = lane(410);
    // The coder's one turn reads the lock from inside the lane, tries to take it as a person would,
    // and leaves an edit nobody committed, so the lane is kept when the attempt is settled.
    const answer = answerFile('lock-410', { issue: 410, verdict: 'failed', reason: 'no fix' });
    const seen = join(scratch, 'seen-410');
    writeFileSync(
      answer.replace(/\.json$/, '.coder.sh'),
      [
        `git worktree list --porcelain | grep '^locked' > '${seen}'`,
        `git worktree lock . >> '${seen}' 2>&1 || echo "refused $?" >> '${seen}'`,
        'echo "mid-edit" > uncommitted.txt',
      ].join('\n'),
    );
    const lines: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(410)]), answer);
    ctx.log = (line: string) => lines.push(line);
    // The one `gh` read on this route is the open pull request list, answered here as empty.
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) =>
      args[0] === 'gh'
        ? { exitCode: 0, stdout: Buffer.from('[]'), stderr: Buffer.from('') }
        : original(args, opts as Parameters<typeof Bun.spawnSync>[1])) as typeof Bun.spawnSync);
    let outcome: Awaited<ReturnType<typeof fixIssue>> | undefined;
    try {
      outcome = await fixIssue(ctx, issue(410));
    } finally {
      spy.mockRestore();
    }
    expect(outcome?.outcome).toBe('failed');
    expect(readFileSync(seen, 'utf8').trim().split('\n')).toEqual([
      `locked loop ${ctx.runId}`,
      `fatal: '.' is already locked, reason: loop ${ctx.runId}`,
      'refused 128',
    ]);
    expect(lines.join('\n')).toContain('keeping the lane: it holds uncommitted changes');
    expect(existsSync(join(dir, 'uncommitted.txt'))).toBe(true);
    expect(lockOf(dir)).toBeNull();
  }, 30_000);

  /**
   * A person locking a lane in the middle of something the loop is doing there: `git worktree lock`
   * is asked for once, immediately before the first command `when` picks, and what git answered is
   * kept. Every command the loop asks for runs as it would have.
   */
  const personLocks = (dir: string, when: (args: string[], cwd?: string) => boolean) => {
    const answers: string[] = [];
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((
      args: string[],
      opts?: { cwd?: string },
    ) => {
      if (answers.length === 0 && when(args, opts?.cwd)) {
        const asked = original(
          ['git', 'worktree', 'lock', '--reason', 'a person, mid-operation', dir],
          { cwd: repo, stdout: 'pipe', stderr: 'pipe' },
        );
        answers.push(`exit ${asked.exitCode}: ${asked.stderr.toString().trim()}`);
      }
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    return { answers, restore: () => spy.mockRestore() };
  };
  /** While the loop is pushing from a lane. */
  const duringThePush = (args: string[]) => args[0] === 'git' && args[1] === 'push';
  /**
   * After the loop last read a lane's protection and before it reads or writes anything in the lane:
   * at its own `git worktree lock`, or, were it to take none, at its first look at the lane's files.
   */
  const afterTheProtectionRead = (dir: string) => (args: string[], cwd?: string) =>
    args[0] === 'git' &&
    ((args[1] === 'worktree' && args[2] === 'lock') || (args[1] === 'status' && cwd === dir));
  const onRemote = (branch: string) =>
    git(repo, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')[0];
  /** A lane a stopped run left: its branch pushed, and one more commit that never was. */
  const leftover = (n: number, branch: string) => {
    const dir = lane(n);
    const pushed = code(dir, branch);
    writeFileSync(join(dir, 'revision.txt'), 'committed, and never pushed\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: the revision');
    return { dir, pushed, unpushed: git(dir, 'rev-parse', 'HEAD') };
  };

  it("holds the lock while a redrive publishes a leftover lane's commits, so a person's lock fails", () => {
    const { dir, unpushed } = leftover(420, 'fix/x-420');
    const ctx = run(420);
    const person = personLocks(dir, duringThePush);
    let out: string;
    try {
      out = worktreeAtPullRequest(ctx, 420, 'fix/x-420');
    } finally {
      person.restore();
    }
    expect(person.answers).toEqual([
      `exit 128: fatal: '${dir}' is already locked, reason: loop ${ctx.runId}`,
    ]);
    expect(onRemote('fix/x-420')).toBe(unpushed);
    // The lane cut in its place is handed back unlocked: the lock was that step's, and the caller takes its own.
    expect(git(out, 'rev-parse', 'HEAD')).toBe(unpushed);
    expect(lockOf(out)).toBeNull();
  });

  it("publishes nothing from a leftover lane a person locked after a redrive's protection read", () => {
    const { dir, pushed, unpushed } = leftover(421, 'fix/x-421');
    const person = personLocks(dir, afterTheProtectionRead(dir));
    try {
      expect(() => worktreeAtPullRequest(run(421), 421, 'fix/x-421')).toThrow(
        'is already locked, reason: a person, mid-operation',
      );
    } finally {
      person.restore();
    }
    expect(person.answers).toEqual(['exit 0: ']);
    expect(onRemote('fix/x-421')).toBe(pushed);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(unpushed);
    expect(lockOf(dir)).toBe('locked a person, mid-operation');
    git(repo, 'worktree', 'unlock', dir);
  });

  it("holds the lock while an abandoned lane's commits are published at its retirement, so a person's lock fails", () => {
    const dir = lane(422);
    const sha = code(dir, 'fix/y-422', false);
    const ctx = run(422);
    const person = personLocks(dir, duringThePush);
    try {
      expect(retireLane(ctx, 422, () => {})).toBe(1);
    } finally {
      person.restore();
    }
    expect(person.answers).toEqual([
      `exit 128: fatal: '${dir}' is already locked, reason: loop ${ctx.runId}`,
    ]);
    expect(onRemote('fix/y-422')).toBe(sha);
    expect(existsSync(dir)).toBe(false);
  });

  it("publishes nothing from an abandoned lane a person locked after its retirement's protection read", () => {
    const dir = lane(423);
    const sha = code(dir, 'fix/y-423', false);
    const said: string[] = [];
    const person = personLocks(dir, afterTheProtectionRead(dir));
    try {
      expect(retireLane(run(423), 423, (line) => said.push(line))).toBe(0);
    } finally {
      person.restore();
    }
    expect(person.answers).toEqual(['exit 0: ']);
    expect(said.join('\n')).toContain('keeping the lane: it could not be locked for this run');
    expect(said.join('\n')).toContain('is already locked, reason: a person, mid-operation');
    expect(onRemote('fix/y-423')).toBe('');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(lockOf(dir)).toBe('locked a person, mid-operation');
    git(repo, 'worktree', 'unlock', dir);
  });

  it('leaves a lock the span around a retirement holds to that span, and takes none of its own', () => {
    const dir = lane(424);
    const sha = code(dir, 'fix/y-424', false);
    const ctx = run(424);
    lockLane(ctx, dir);
    // Kept by the uncommitted edit, so the retirement returns with the lane standing.
    writeFileSync(join(dir, 'uncommitted.txt'), 'mid-edit\n');
    expect(retireLane(ctx, 424, () => {})).toBe(0);
    expect(lockOf(dir)).toBe(`locked loop ${ctx.runId}`);
    expect(onRemote('fix/y-424')).toBe('');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    unlockLane(ctx, dir);
  });

  it('lets go of a lane it locked for itself and then keeps, at a redrive and at a retirement', () => {
    const dir = lane(426);
    writeFileSync(join(dir, 'uncommitted.txt'), 'mid-edit\n');
    const ctx = run(426);
    const asked: string[] = [];
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'git' && args[1] === 'worktree' && args[2] !== 'list') asked.push(args[2]);
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    try {
      expect(() => worktreeAtPullRequest(ctx, 426, 'fix/x-426')).toThrow(
        'dirty from an earlier run',
      );
      expect(lockOf(dir)).toBeNull();
      expect(retireLane(ctx, 426, () => {})).toBe(0);
      expect(lockOf(dir)).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(asked).toEqual(['lock', 'unlock', 'lock', 'unlock']);
    expect(existsSync(join(dir, 'uncommitted.txt'))).toBe(true);
  });

  it('holds the lock while it detaches a dead lane holding the branch, and detaches nothing a person locked first', () => {
    const here = join(repo, 'wt', 'issue-425');
    const held = join(repo, 'wt', 'issue-425-before');
    git(repo, 'worktree', 'add', '-q', '--detach', held, 'origin/main');
    const sha = code(held, 'fix/x-425');
    const ctx = run(425);
    const first = personLocks(held, afterTheProtectionRead(held));
    try {
      expect(() => releaseBranch(ctx, 425, 'fix/x-425', here)).toThrow(
        'is already locked, reason: a person, mid-operation',
      );
    } finally {
      first.restore();
    }
    expect(first.answers).toEqual(['exit 0: ']);
    expect(git(held, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/x-425');
    git(repo, 'worktree', 'unlock', held);

    const second = personLocks(held, (args) => args[1] === 'checkout');
    try {
      releaseBranch(ctx, 425, 'fix/x-425', here);
    } finally {
      second.restore();
    }
    expect(second.answers).toEqual([
      `exit 128: fatal: '${held}' is already locked, reason: loop ${ctx.runId}`,
    ]);
    expect(git(held, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(git(held, 'rev-parse', 'HEAD')).toBe(sha);
    expect(lockOf(held)).toBeNull();
  });

  /**
   * Makes `git worktree list --porcelain` fail once, the first time it is asked after the run has
   * released its claim on the issue: the first read a retirement makes. A `gh` read is answered here,
   * and the fake tracker holds issues alone, so a write to the pull request is taken here too.
   */
  const listFailsOnceAtRetirement = (io: FakeTracker, n: number, gh = '') => {
    let armed = false;
    let failures = 0;
    const write = io.write.bind(io);
    io.write = (op) => {
      if (op.argv[1] !== 'pr') write(op);
      if (op.description === `unlabel #${n} loop/working`) armed = true;
    };
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from(gh), stderr: Buffer.from('') };
      if (armed && args.slice(0, 4).join(' ') === 'git worktree list --porcelain') {
        armed = false;
        failures += 1;
        return {
          exitCode: 128,
          stdout: Buffer.from(''),
          stderr: Buffer.from('fatal: the worktree list could not be read'),
        };
      }
      return original(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
    return { failures: () => failures, restore: () => spy.mockRestore() };
  };

  it('lets go of the lane a fix leaves standing when its retirement throws', async () => {
    const dir = lane(430);
    const answer = answerFile('lock-430', { issue: 430, verdict: 'failed', reason: 'no fix' });
    const io = new FakeTracker(BOT, [fakeIssue(430)]);
    const ctx = context(io, answer);
    // The one `gh` read on this route is the open pull request list, answered here as empty.
    const fault = listFailsOnceAtRetirement(io, 430, '[]');
    try {
      await expect(fixIssue(ctx, issue(430))).rejects.toThrow('git worktree list --porcelain');
    } finally {
      fault.restore();
    }
    expect(fault.failures()).toBe(1);
    expect(existsSync(dir)).toBe(true);
    expect(lockOf(dir)).toBeNull();
  }, 30_000);

  it('lets go of the lane a redrive leaves standing when its retirement throws', async () => {
    git(repo, 'push', '-q', 'origin', 'origin/main:refs/heads/fix/x-431');
    const dir = join(repo, 'wt', 'issue-431');
    const io = new FakeTracker(BOT, [fakeIssue(431)]);
    const ctx = context(io, 'unused');
    const seen: (string | null)[] = [];
    const fault = listFailsOnceAtRetirement(io, 431);
    // The redrive's first write, returning the pull request to draft, fails: the lane is cut and
    // locked by then, and the throw is recorded, so the redrive goes on to retire the lane.
    const write = io.write;
    io.write = (op) => {
      if (op.argv[1] === 'pr' && op.argv[2] === 'ready') {
        seen.push(lockOf(dir));
        throw new Error('the pull request could not be returned to draft');
      }
      write(op);
    };
    try {
      await expect(
        redriveIssue(ctx, issue(431), { number: 9431, branch: 'fix/x-431' }, 'the objection'),
      ).rejects.toThrow('git worktree list --porcelain');
    } finally {
      fault.restore();
    }
    expect(seen).toEqual([`locked loop ${ctx.runId}`]);
    expect(fault.failures()).toBe(1);
    expect(existsSync(dir)).toBe(true);
    expect(lockOf(dir)).toBeNull();
  }, 30_000);

  it('lets go of the lane a resume leaves standing when its retirement throws', async () => {
    const dir = lane(432);
    code(dir, 'fix/x-432');
    const io = new FakeTracker(BOT, [fakeIssue(432)]);
    const lines: string[] = [];
    const ctx = context(io, 'unused');
    ctx.log = (line: string) => lines.push(line);
    const fault = listFailsOnceAtRetirement(io, 432);
    // Its review budget is spent, so the resumed span ends at once, as a dead letter, and retires the lane.
    const spent = { ...issue(432), labels: [{ name: 'loop/reviews: 3' }] };
    const result = {
      issue: 432,
      verdict: 'fixed' as const,
      reason: 'done',
      pr: 9432,
      branch: 'fix/x-432',
    };
    // The pool the resumes run in reports a lane's throw and goes on to the next, so this settles.
    const reported = spyOn(console, 'error').mockImplementation(() => {});
    let threw: string;
    try {
      await resumeStranded(ctx, [{ issue: spent, cwd: dir, result }], 1, 3);
      threw = reported.mock.calls.flat().join('\n');
    } finally {
      reported.mockRestore();
      fault.restore();
    }
    expect(threw).toContain('#432 threw: git worktree list --porcelain');
    expect(lines.join('\n')).toContain('The review budget of 3 rounds was already spent');
    expect(fault.failures()).toBe(1);
    expect(existsSync(dir)).toBe(true);
    expect(lockOf(dir)).toBeNull();
  }, 30_000);
});

describe("a confirmer's scratch directory", () => {
  it('is made fresh for each confirmation, leaving a directory at the old predictable path alone', async () => {
    const runs = join(scratch, 'runs');
    const theirs = join(runs, `confirm-224-${process.pid}`);
    mkdirSync(theirs, { recursive: true });
    writeFileSync(join(theirs, 'theirs.txt'), "not the confirmer's\n");
    const before = new Set(readdirSync(runs));
    const answer = answerFile('confirm-224', { issue: 224, agree: true, reason: 'checked' });
    try {
      const ctx = context(new FakeTracker(BOT, [fakeIssue(224)]), 'unused');
      ctx.seats.confirmer = { engine: 'fixture2', model: answer };
      ctx.promptsDirs = [
        ...ctx.promptsDirs,
        join(import.meta.dir, '..', '..', 'appraise-github-issues', 'prompts'),
      ];
      for (const verdict of ['answered', 'obsolete'] as const) {
        const confirmed = await confirmWorkerClose(
          ctx,
          issue(224),
          { issue: 224, verdict, reason: 'r', answer: 'a', closeComment: 'c' },
          () => {},
        );
        expect(confirmed).toMatchObject({ agree: true, reason: 'checked' });
        expect(existsSync(join(theirs, 'theirs.txt'))).toBe(true);
      }
      // Each confirmation removed the directory it made, and only that.
      expect(
        readdirSync(runs).filter((name) => name.startsWith('confirm-224-') && !before.has(name)),
      ).toEqual([]);
    } finally {
      for (const name of readdirSync(runs))
        if (!before.has(name)) rmSync(join(runs, name), { recursive: true, force: true });
      rmSync(theirs, { recursive: true, force: true });
      rmSync(answer, { force: true });
    }
  });
});

describe("the coder's answer is believed only as far as the remote bears it out", () => {
  it('believes a coded push that is the lane head and on the remote', async () => {
    const dir = lane(20);
    const sha = code(dir, 'fix/twenty-20');
    const answer = answerFile('coded-20', {
      issue: 20,
      verdict: 'coded',
      reason: 'done',
      branch: 'fix/twenty-20',
      sha,
      gated: sha,
      handoff: 'changed twenty',
      touches: ['code', 'nonsense'],
    });
    const result = await runCode(context(new FakeTracker(BOT), answer), issue(20), dir, 2, {
      kind: 'first',
    });
    expect(result.verdict).toBe('coded');
    expect(result.touches).toEqual(['code']);
  });

  it('refuses a coded answer whose commit never reached the remote: the push is the fact', async () => {
    const dir = lane(21);
    const sha = code(dir, 'fix/twentyone-21', false);
    const answer = answerFile('coded-21', {
      issue: 21,
      verdict: 'coded',
      reason: 'done',
      branch: 'fix/twentyone-21',
      sha,
      gated: sha,
      handoff: 'h',
    });
    const result = await runCode(context(new FakeTracker(BOT), answer), issue(21), dir, 2, {
      kind: 'first',
    });
    expect(result.verdict).toBe('failed');
    expect(result.reason).toContain('the push is the fact, and it did not happen');
  });

  it('refuses a coded answer pushed onto the base branch', async () => {
    const dir = lane(22);
    const answer = answerFile('coded-22', {
      issue: 22,
      verdict: 'coded',
      reason: 'done',
      branch: 'main',
      sha: base,
      gated: base,
      handoff: 'h',
    });
    const result = await runCode(context(new FakeTracker(BOT), answer), issue(22), dir, 2, {
      kind: 'first',
    });
    expect(result.verdict).toBe('failed');
    expect(result.reason).toContain('onto the base branch');
  });

  it('refuses a coded answer with no hand-off for the prover', async () => {
    const dir = lane(23);
    const sha = code(dir, 'fix/twentythree-23');
    const answer = answerFile('coded-23', {
      issue: 23,
      verdict: 'coded',
      reason: 'done',
      branch: 'fix/twentythree-23',
      sha,
      gated: sha,
      handoff: ' ',
    });
    const result = await runCode(context(new FakeTracker(BOT), answer), issue(23), dir, 2, {
      kind: 'first',
    });
    expect(result.verdict).toBe('failed');
  });

  it("removes an earlier proof when it starts: a revision's old proof must never be resumed into review", async () => {
    const dir = lane(25);
    writeFileSync(
      join(dir, 'loop-proof.json'),
      JSON.stringify({ issue: 25, verdict: 'proved', reason: 'old', pr: 1, sha: base }),
    );
    const answer = answerFile('escape-25', {
      issue: 25,
      verdict: 'needs-human',
      reason: 'stopped',
    });
    await runCode(context(new FakeTracker(BOT), answer), issue(25), dir, 2, {
      kind: 'revision',
      branch: 'fix/x-25',
      text: 'blocked',
    });
    expect(existsSync(join(dir, 'loop-proof.json'))).toBe(false);
  });

  it('passes an escape through untouched', async () => {
    const dir = lane(24);
    const answer = answerFile('escape-24', {
      issue: 24,
      verdict: 'needs-decision',
      reason: 'which currency?',
    });
    const result = await runCode(context(new FakeTracker(BOT), answer), issue(24), dir, 2, {
      kind: 'first',
    });
    expect(result).toMatchObject({ verdict: 'needs-decision', reason: 'which currency?' });
  });
});

describe('the conflict coder leaves publication to the driver', () => {
  const brief = (n: number): CodeBrief => ({
    kind: 'conflict',
    branch: `fix/conflict-${n}`,
    base,
    paths: ['a.txt'],
    text: 'resolve the landing conflict',
  });
  const script = (answer: string, text: string) =>
    writeFileSync(answer.replace(/(\.json)?$/, '.coder-conflict.sh'), `set -eu\n${text}\n`);

  it('concludes a detached merge locally, clears the old proof, and receives the pinned brief', async () => {
    const dir = lane(40);
    git(dir, 'switch', '-q', '-c', 'fix/conflict-40');
    writeFileSync(join(dir, 'a.txt'), 'branch intent\n');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-q', '-m', 'fix: branch intent');
    git(dir, 'push', '-q', 'origin', 'HEAD');
    const start = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '--detach', base);
    writeFileSync(join(dir, 'a.txt'), 'base intent\n');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-q', '-m', 'fix: base intent');
    const pinned = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '--detach', start);
    const merge = Bun.spawnSync(
      ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '--no-edit', pinned],
      { cwd: dir, stdout: 'pipe', stderr: 'pipe' },
    );
    expect(merge.exitCode).toBe(1);
    writeFileSync(join(dir, 'loop-proof.json'), '{}');
    const answer = answerFile('conflict-40', {
      issue: 40,
      verdict: 'coded',
      reason: 'resolved',
      branch: 'fix/conflict-40',
      handoff: 'kept both intents',
    });
    script(
      answer,
      `test ! -e loop-proof.json
printf 'branch intent\\nbase intent\\n' > a.txt
git add a.txt
git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --no-edit
bun -e 'const fs = require("node:fs"); const a = JSON.parse(fs.readFileSync("loop-code.json", "utf8")); a.sha = a.gated = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim(); fs.writeFileSync("loop-code.json", JSON.stringify(a));'`,
    );
    const original = ENGINES.fixture.command;
    let prompt = '';
    ENGINES.fixture.command = (cwd, text, model) => {
      prompt = text;
      return original(cwd, text, model);
    };
    try {
      const result = await runCode(context(new FakeTracker(BOT), answer), issue(40), dir, 2, {
        ...brief(40),
        base: pinned,
      } as CodeBrief);
      const head = git(dir, 'rev-parse', 'HEAD');
      expect(result).toMatchObject({ verdict: 'coded', sha: head, gated: head });
      expect(git(dir, 'rev-list', '--parents', '-n', '1', 'HEAD')).toBe(
        `${head} ${start} ${pinned}`,
      );
      expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
      expect(git(dir, 'ls-remote', 'origin', 'refs/heads/fix/conflict-40').split(/\s/)[0]).toBe(
        start,
      );
      for (const text of [
        'fix/conflict-40',
        pinned,
        'a.txt',
        'detached on purpose',
        'conclude this merge',
        'Do not push',
        'resolve the landing conflict',
      ])
        expect(prompt).toContain(text);
    } finally {
      ENGINES.fixture.command = original;
    }
  });

  for (const [index, bad] of [
    { branch: 'fix/other' },
    { sha: 'a'.repeat(40) },
    { gated: 'b'.repeat(40) },
    { handoff: ' ' },
    { handoff: undefined },
  ].entries()) {
    it(`rejects an invalid conflict answer ${JSON.stringify(bad)}`, async () => {
      const n = 41 + index;
      const dir = lane(n);
      const head = git(dir, 'rev-parse', 'HEAD');
      const answer = answerFile(`conflict-${n}`, {
        issue: n,
        verdict: 'coded',
        reason: 'done',
        branch: `fix/conflict-${n}`,
        sha: head,
        gated: head,
        handoff: 'h',
        ...bad,
      });
      expect(
        (await runCode(context(new FakeTracker(BOT), answer), issue(n), dir, 2, brief(n))).verdict,
      ).toBe('failed');
    });
  }

  for (const kind of ['first', 'continue', 'revision', 'unproved'] as const) {
    it(`still requires a remote head for ${kind}`, async () => {
      const n = 50 + ['first', 'continue', 'revision', 'unproved'].indexOf(kind);
      const dir = lane(n);
      const branch = `fix/unpushed-${n}`;
      const sha = code(dir, branch, false);
      const answer = answerFile(`unpushed-${n}`, {
        issue: n,
        verdict: 'coded',
        reason: 'done',
        branch,
        sha,
        gated: sha,
        handoff: 'h',
      });
      const result = await runCode(context(new FakeTracker(BOT), answer), issue(n), dir, 2, {
        kind,
        branch,
        text: 'continue',
      });
      expect(result.verdict).toBe('failed');
      expect(result.reason).toContain('the push is the fact');
    });
  }

  it('fails an upstream refusal once, without retrying or backing off', async () => {
    const dir = lane(46);
    const head = git(dir, 'rev-parse', 'HEAD');
    const answer = answerFile('conflict-46', {
      issue: 46,
      verdict: 'coded',
      reason: 'done',
      branch: 'fix/conflict-46',
      sha: head,
      gated: head,
      handoff: 'h',
    });
    script(answer, 'echo "service unavailable"\nexit 1');
    const ctx = context(new FakeTracker(BOT), answer);
    const lines: string[] = [];
    ctx.log = (line) => lines.push(line);
    let retries = 0;
    const result = await runCode(ctx, issue(46), dir, 2, brief(46), () => {
      retries++;
    });
    expect(result.verdict).toBe('failed');
    expect(result.reason).toContain('service unavailable');
    expect(lines.filter((line) => line.includes('running coder-conflict'))).toHaveLength(1);
    expect(lines.some((line) => line.includes('retrying'))).toBe(false);
    expect(retries).toBe(0);
  }, 5000);

  it('uses the worker cap and distrusts the answer already copied before the kill', async () => {
    const dir = lane(47);
    const head = git(dir, 'rev-parse', 'HEAD');
    const answer = answerFile('conflict-47', {
      issue: 47,
      verdict: 'coded',
      reason: 'done',
      branch: 'fix/conflict-47',
      sha: head,
      gated: head,
      handoff: 'h',
    });
    script(answer, 'echo "answer copied"\nsleep 60');
    const ctx = context(new FakeTracker(BOT), answer);
    ctx.knobs.agentTimeoutMinutes = { worker: 0.01, default: 10 };
    expect(agentCapMs(ctx, 'coder-conflict')).toBe(600);
    const lines: string[] = [];
    ctx.log = (line) => lines.push(line);
    const result = await runCode(ctx, issue(47), dir, 2, brief(47));
    expect(result.verdict).toBe('failed');
    expect(result.reason).toContain('timed out at 0.01 minutes');
    expect(result.reason).toContain('answer copied');
    expect(existsSync(join(dir, 'loop-code.json'))).toBe(false);
    expect(lines.filter((line) => line.includes('running coder-conflict'))).toHaveLength(1);
  }, 5000);
});

describe('the deciding command and its gate instructions', () => {
  const head = 'a'.repeat(40);
  for (const [ciCommand, gated, expected] of [
    ['bun run ci', head, 'bun run ci'],
    ['bun run ci', 'b'.repeat(40), 'bun run ci'],
    ['bun run ci', '', 'bun run ci'],
    [undefined, 'b'.repeat(40), 'bun run check'],
    [undefined, '', 'bun run check'],
    [undefined, head, null],
  ] as const) {
    it(`selects and renders ci=${ciCommand}, gated=${gated || 'unknown'}`, () => {
      const project = {
        ...PROJECT,
        ciCommand,
        checkCommand: 'bun run check',
        installCommand: 'bun install --frozen-lockfile',
      };
      expect(decidingCommand(project, head, gated)).toBe(expected);
      const text = gateText(project, head, gated);
      expect(text).not.toContain('{{');
      expect(text).toContain(head);
      if (expected === null) {
        expect(text).toContain('do not run it again');
        expect(text).not.toContain(project.installCommand);
        expect(text).not.toContain('gateRun');
      } else {
        expect(text).toContain(`deciding command \`${expected}\``);
        expect(text.indexOf(project.installCommand)).toBeLessThan(text.indexOf(expected));
        if (ciCommand && gated !== head) {
          expect(text.indexOf(project.checkCommand)).toBeGreaterThan(
            text.indexOf(project.installCommand),
          );
          expect(text.indexOf(project.checkCommand)).toBeLessThan(text.indexOf(ciCommand));
        }
        if (ciCommand && gated === head) expect(text).not.toContain(project.checkCommand);
        for (const required of [
          'unprovable',
          'gateRun',
          'exactly as given',
          'full SHA',
          'numeric exitCode',
        ])
          expect(text).toContain(required);
      }
    });
  }

  it('treats an unknown gated commit as owing a run even without a known head', () => {
    expect(decidingCommand(PROJECT, '', '')).toBe(PROJECT.checkCommand);
  });

  it('allows an omitted command and rejects unusable supplied values', () => {
    expect(ciCommandFault(undefined)).toBeNull();
    expect(ciCommandFault(' bun run ci ')).toBeNull();
    for (const value of ['', '  ', null, 0, false, [], {}])
      expect(ciCommandFault(value)).toContain('project.ciCommand');
  });
});

describe("the CI job's environment, for the gate runs on a change already made", () => {
  const head = 'a'.repeat(40);
  // Named so no shell that runs this file holds them; the second is given a lane value below.
  const ciEnvironment = {
    LOOP_TEST_STAGE_LINK: '{"stage":"test"}',
    LOOP_TEST_APP_REGION: 'the CI value',
  };
  const NAMES = ['LOOP_TEST_APP_REGION', 'LOOP_TEST_STAGE_LINK'];
  const project = { ...PROJECT, checkCommand: 'bun run check', ciEnvironment };

  it('allows an omitted environment and rejects unusable supplied values', () => {
    expect(ciEnvironmentFault(undefined)).toBeNull();
    expect(ciEnvironmentFault(ciEnvironment)).toBeNull();
    expect(ciEnvironmentFault({ _under: '' })).toBeNull();
    for (const value of [
      {},
      null,
      'STAGE=test',
      ['STAGE'],
      { STAGE: 1 },
      { STAGE: undefined },
      { 'NOT-A-NAME': 'x' },
      { '1ST': 'x' },
      { '': 'x' },
      { STAGE: 'test', LOOP_ROLE: 'reviewer' },
      { ANTHROPIC_API_KEY: 'k' },
    ])
      expect(ciEnvironmentFault(value), JSON.stringify(value)).toContain('project.ciEnvironment');
  });

  it("owes the deciding run at the head the coder gated, whose gate ran in the lane's own environment", () => {
    expect(decidingCommand({ ...project, ciEnvironment: undefined }, head, head)).toBeNull();
    expect(decidingCommand(project, head, head)).toBe('bun run check');
    expect(decidingCommand({ ...project, ciCommand: 'bun run ci' }, head, head)).toBe('bun run ci');
    const text = gateText(project, head, head);
    expect(text).toContain('deciding command `bun run check`');
    expect(text).not.toContain('do not run it again');
  });

  it('tells the prover which environment its runs are in, and how the record and the receipt say so', () => {
    const set = gateText(project, head, '');
    expect(set).toContain(
      "The driver has set the CI job's environment for this turn, so these runs see what CI's will; the variables are `LOOP_TEST_APP_REGION`, `LOOP_TEST_STAGE_LINK`.",
    );
    expect(set).toContain(
      'each of which prints nothing and exits 0 only when its variable arrived: `printenv LOOP_TEST_APP_REGION >/dev/null`, `printenv LOOP_TEST_STAGE_LINK >/dev/null`.',
    );
    expect(set).not.toContain(`printenv ${NAMES.join(' ')}`);
    expect(set).toContain('if a check fails, return `needs-human` naming its variable');
    expect(set).toContain(`Add \`environment\` to \`gateRun\`: \`${JSON.stringify(NAMES)}\``);
    expect(set).toContain('say it ran with those CI variables set, by name and never by value');
    // The names reach the prompt; the values stay in the config.
    for (const value of Object.values(ciEnvironment)) expect(set).not.toContain(value);
    expect(set).not.toContain('local run');

    const lane = gateText({ ...project, ciEnvironment: undefined }, head, '');
    expect(lane).toContain("these runs are in this checkout's own environment");
    expect(lane).toContain("say it was a local run without the CI job's environment");
    expect(lane).not.toContain('environment` to `gateRun`');
    expect(lane).not.toContain('printenv');
  });

  it('gives the prover one check a variable, so a missing second one fails by itself and no value is printed', () => {
    const text = gateText(project, head, '');
    const checks = [...text.matchAll(/`(printenv [^`]+)`/g)].map((match) => match[1] ?? '');
    expect(checks).toEqual(NAMES.map((name) => `printenv ${name} >/dev/null`));
    /** Each check's exit code and output in a shell holding only the given variables. */
    const run = (held: Record<string, string>) =>
      checks.map((check) => {
        const { exitCode, stdout, stderr } = Bun.spawnSync(['sh', '-c', check], {
          env: { PATH: process.env.PATH ?? '', ...held },
        });
        return { exitCode, output: `${stdout}${stderr}` };
      });
    expect(run(ciEnvironment)).toEqual([
      { exitCode: 0, output: '' },
      { exitCode: 0, output: '' },
    ]);
    expect(run({ LOOP_TEST_APP_REGION: ciEnvironment.LOOP_TEST_APP_REGION })).toEqual([
      { exitCode: 0, output: '' },
      { exitCode: 1, output: '' },
    ]);
  });

  it('sets the variables over the inherited ones for a prover turn on a change, and for no coder or proof-only turn', async () => {
    const dir = lane(164);
    const branch = 'fix/environment-164';
    const sha = code(dir, branch);
    const seen = join(scratch, 'environment-164.seen');
    const answer = answerFile('environment-164', { issue: 164, verdict: 'failed', reason: 'r' });
    // One printenv a name: Apple's and FreeBSD's read only the first of several.
    const reads = `{ ${NAMES.map((name) => `printenv ${name}`).join('; ')}; } > '${seen}' || true\n`;
    for (const role of ['coder', 'prover'])
      writeFileSync(answer.replace(/\.json$/, `.${role}.sh`), reads);
    const ctx = context(new FakeTracker(BOT), answer, project);
    const lines: string[] = [];
    ctx.log = (line) => lines.push(line);
    const turn = async (run: () => Promise<unknown>) => {
      rmSync(seen, { force: true });
      await run();
      return readFileSync(seen, 'utf8').trim().split('\n').filter(Boolean);
    };
    const logged = () =>
      readFileSync(/log: ([^)]+)\)/.exec(lines.at(-1) ?? '')?.[1] ?? '', 'utf8').split('\n')[0];
    process.env.LOOP_TEST_APP_REGION = 'the lane value';
    try {
      const coded = { branch, gated: sha };
      expect(
        await turn(() => runProve(ctx, issue(164), dir, coded, { kind: 'handoff', text: 'h' })),
      ).toEqual(['the CI value', '{"stage":"test"}']);
      expect(logged()).toContain(`with the CI environment set (${NAMES.join(', ')})`);
      expect(
        await turn(() => runProve(ctx, issue(164), dir, coded, { kind: 'reproof', text: 'r' })),
      ).toEqual(['the CI value', '{"stage":"test"}']);
      expect(
        await turn(() =>
          runProve(ctx, issue(164), dir, coded, { kind: 'proof-only', text: 'h', base }),
        ),
      ).toEqual(['the lane value']);
      expect(logged()).not.toContain('CI environment');
      expect(await turn(() => runCode(ctx, issue(164), dir, 2, { kind: 'first' }))).toEqual([
        'the lane value',
      ]);
      // With none configured, a prover turn has the lane's environment too.
      const bare = context(new FakeTracker(BOT), answer);
      expect(
        await turn(() => runProve(bare, issue(164), dir, coded, { kind: 'handoff', text: 'h' })),
      ).toEqual(['the lane value']);
    } finally {
      delete process.env.LOOP_TEST_APP_REGION;
    }
  });

  it('refuses a proved whose record does not name the configured environment, at the head the coder gated', async () => {
    const dir = lane(165);
    const branch = 'fix/environment-165';
    const sha = code(dir, branch);
    const prove = (gateRun: unknown, over: ProjectConfig = project) =>
      runProve(
        context(
          new FakeTracker(BOT),
          answerFile('environment-165', {
            issue: 165,
            verdict: 'proved',
            reason: 'proved',
            pr: 165,
            sha,
            gateRun,
          }),
          over,
        ),
        issue(165),
        dir,
        { branch, gated: sha },
        { kind: 'handoff', text: 'h' },
      );
    const passing = { command: project.checkCommand, sha, exitCode: 0 };
    for (const [what, gateRun] of [
      ['no record', undefined],
      ['a record naming no environment', passing],
      ['an empty environment', { ...passing, environment: [] }],
      ['one variable of the two', { ...passing, environment: ['LOOP_TEST_STAGE_LINK'] }],
      ['another variable beside them', { ...passing, environment: [...NAMES, 'CI'] }],
      ['another variable in place of one', { ...passing, environment: [NAMES[0], 'CI'] }],
      ['an environment that is not a list', { ...passing, environment: NAMES.join(', ') }],
      ['the environment on a failing run', { ...passing, exitCode: 1, environment: NAMES }],
    ] as const) {
      const result = await prove(gateRun);
      expect(result.verdict, what).toBe('failed');
      expect(result.reason, what).toContain(
        `the deciding command \`bun run check\` at ${sha.slice(0, 12)} in the CI environment (${NAMES.join(', ')})`,
      );
    }
    for (const environment of [NAMES, [...NAMES].reverse()])
      expect(await prove({ ...passing, environment })).toMatchObject({
        verdict: 'proved',
        gateRun: { ...passing, environment },
      });
    // With none configured the coder's gate stands here, and a record naming one is not asked for.
    const bare = { ...project, ciEnvironment: undefined };
    expect((await prove(undefined, bare)).verdict).toBe('proved');
    const moved = await runProve(
      context(
        new FakeTracker(BOT),
        answerFile('environment-165', {
          issue: 165,
          verdict: 'proved',
          reason: 'proved',
          pr: 165,
          sha,
          gateRun: passing,
        }),
        bare,
      ),
      issue(165),
      dir,
      { branch, gated: '' },
      { kind: 'handoff', text: 'h' },
    );
    expect(moved).toMatchObject({ verdict: 'proved', gateRun: passing });
  });
});

describe("the prover's answer is believed only on the head it was given", () => {
  it('believes a proof pinned to the lane head, naming its pull request', async () => {
    const dir = lane(30);
    const sha = code(dir, 'fix/thirty-30');
    const answer = answerFile('proved-30', {
      issue: 30,
      verdict: 'proved',
      reason: 'proved',
      pr: 300,
      sha,
    });
    const result = await runProve(
      context(new FakeTracker(BOT), answer),
      issue(30),
      dir,
      { branch: 'fix/thirty-30', gated: sha },
      { kind: 'handoff', text: 'h' },
    );
    expect(result).toMatchObject({ verdict: 'proved', pr: 300, branch: 'fix/thirty-30' });
  });

  for (const ciCommand of [undefined, 'bun run ci']) {
    it(`passes gateRun through and renders the command coverage for ci=${ciCommand}`, async () => {
      const n = ciCommand ? 35 : 34;
      const dir = lane(n);
      const branch = `fix/record-${n}`;
      const sha = code(dir, branch);
      const gateRun = { command: ciCommand ?? PROJECT.checkCommand, sha, exitCode: 0 };
      const answer = answerFile(`proved-${n}`, {
        issue: n,
        verdict: 'proved',
        reason: 'proved',
        pr: n,
        sha,
        gateRun,
      });
      const ctx = context(new FakeTracker(BOT), answer);
      ctx.project = { ...PROJECT, ciCommand };
      const original = ENGINES.fixture.command;
      let prompt = '';
      ENGINES.fixture.command = (cwd, text, model) => {
        prompt = text;
        return original(cwd, text, model);
      };
      try {
        const result = await runProve(
          ctx,
          issue(n),
          dir,
          { branch, gated: '' },
          { kind: 'handoff', text: 'h' },
        );
        expect(result.verdict).toBe('proved');
        expect(result.gateRun).toEqual(gateRun);
        expect(prompt).toContain(gateText(ctx.project, sha, ''));
        expect(prompt).not.toMatch(/\{\{[A-Z_]+\}\}/);
        if (ciCommand) {
          expect(prompt).toContain(`The configured CI command is \`${ciCommand}\``);
          expect(prompt).not.toContain('Read `.github/workflows/`');
        } else expect(prompt).toContain('Read `.github/workflows/`');
      } finally {
        ENGINES.fixture.command = original;
      }
    });
  }

  for (const [n, when, ciCommand, gatedOf] of [
    [770, 'ciCommand set at the head the coder gated', 'bun run ci', (sha: string) => sha],
    [771, 'ciCommand unset and the head moved', undefined, () => base],
    [772, 'ciCommand unset and the gated commit unknown', undefined, () => ''],
  ] as const) {
    it(`refuses a proved with no passing record of the deciding command at the lane head: ${when}`, async () => {
      const dir = lane(n);
      const branch = `fix/owed-${n}`;
      const sha = code(dir, branch);
      const project = { ...PROJECT, checkCommand: 'bun run check', ciCommand };
      const command = ciCommand ?? project.checkCommand;
      const prove = (gateRun: unknown, over: object = {}) =>
        runProve(
          context(
            new FakeTracker(BOT),
            answerFile(`owed-${n}`, {
              issue: n,
              verdict: 'proved',
              reason: 'proved',
              pr: n,
              sha,
              gateRun,
              ...over,
            }),
            project,
          ),
          issue(n),
          dir,
          { branch, gated: gatedOf(sha) },
          { kind: 'handoff', text: 'h' },
        );
      const passing = { command, sha, exitCode: 0 };
      for (const [what, gateRun] of [
        ['no record', undefined],
        ['a record that is not an object', 'passed'],
        ['another command', { ...passing, command: 'bun test focused' }],
        ['another SHA', { ...passing, sha: base }],
        ['a non-zero exit code', { ...passing, exitCode: 1 }],
        ['a non-numeric exit code', { ...passing, exitCode: '0' }],
      ] as const) {
        const result = await prove(gateRun);
        expect(result.verdict, what).toBe('failed');
        expect(result.reason, what).toContain(`the deciding command \`${command}\``);
        if (gateRun) expect(result.reason, what).toContain(JSON.stringify(gateRun));
        else expect(result.reason, what).toContain('gateRun is absent');
      }
      expect(await prove(passing)).toMatchObject({
        verdict: 'proved',
        pr: n,
        branch,
        gateRun: passing,
      });
      // A passing record buys nothing the earlier checks refuse.
      const unnamed = await prove(passing, { pr: undefined });
      expect(unnamed.verdict).toBe('failed');
      expect(unnamed.reason).toContain('without naming the pull request');
      const elsewhere = await prove(passing, { sha: base });
      expect(elsewhere.verdict).toBe('failed');
      expect(elsewhere.reason).toContain('pushes nothing');
    });
  }

  it('does not leave a proof it refused for its record where the resume of a dead lane would believe it', async () => {
    const dir = lane(774);
    const branch = 'fix/owed-774';
    const sha = code(dir, branch);
    // The announcement says the coder gated this head, so with no ciCommand the resume owes no
    // record; a more-evidence turn is handed no gated commit, so it owes one.
    const io = new FakeTracker(BOT, [fakeIssue(774)]);
    io.comment(
      774,
      BOT,
      codedComment('run-1', { branch, sha, gated: sha, touches: ['code'] }, 'the hand-off'),
    );
    const turn = (gateRun: unknown, gated: string, brief: ProveBrief) => {
      const answer = { issue: 774, verdict: 'proved', reason: 'proved', pr: 774, sha, gateRun };
      const ctx = context(io, answerFile('owed-774', answer));
      return runProve(ctx, issue(774), dir, { branch, gated }, brief).then((result) => ({
        result,
        stranded: strandedVerdict(ctx, 774, dir),
      }));
    };
    const more: ProveBrief = { kind: 'more-evidence', text: 'more' };

    const refused = await turn(undefined, '', more);
    expect(refused.result.verdict).toBe('failed');
    expect(refused.result.reason).toContain('gateRun is absent');
    expect(refused.stranded).toBeNull();

    // A believed proof stays for the resume: one with the record it owed, and a gated hand-off's.
    const fixed = { issue: 774, verdict: 'fixed', pr: 774 };
    const recorded = await turn({ command: PROJECT.checkCommand, sha, exitCode: 0 }, '', more);
    expect(recorded.result.verdict).toBe('proved');
    expect(recorded.stranded).toMatchObject(fixed);
    const gated = await turn(undefined, sha, { kind: 'handoff', text: 'h' });
    expect(gated.result.verdict).toBe('proved');
    expect(gated.stranded).toMatchObject(fixed);
  });

  it('asks no record of an answer that is not proved', async () => {
    const dir = lane(773);
    const branch = 'fix/owed-773';
    const sha = code(dir, branch);
    const project = { ...PROJECT, ciCommand: 'bun run ci' };
    for (const verdict of ['unprovable', 'needs-decision', 'needs-human', 'failed'] as const) {
      const result = await runProve(
        context(
          new FakeTracker(BOT),
          answerFile(`owed-773-${verdict}`, { issue: 773, verdict, reason: 'r', brief: 'b' }),
          project,
        ),
        issue(773),
        dir,
        { branch, gated: sha },
        { kind: 'handoff', text: 'h' },
      );
      expect(result.verdict).toBe(verdict);
      expect(result.reason).toBe('r');
    }
  });

  /** Runs the prover on a coded lane, playing a seat that stages one receipt where its prompt says to. */
  async function stagedTurn(n: number, brief: ProveBrief, answer: object | null) {
    const dir = lane(n);
    const branch = `fix/staged-${n}`;
    const sha = code(dir, branch);
    const ctx = context(
      new FakeTracker(BOT),
      answerFile(`staged-${n}`, { issue: n, reason: 'r', sha, ...answer }),
    );
    const original = ENGINES.fixture.command;
    const seen = { staging: '', there: false, prompt: '' };
    ENGINES.fixture.command = (cwd, text, model) => {
      seen.prompt = text;
      seen.staging = /`([^`]*prove-\d+-[^`]*)` is an empty directory/.exec(text)?.[1] ?? '';
      seen.there = seen.staging !== '' && readdirSync(seen.staging).length === 0;
      if (seen.there) writeFileSync(join(seen.staging, 'receipt.txt'), 'gate output\n');
      return answer ? original(cwd, text, model) : ['sh', '-c', 'exit 3'];
    };
    try {
      const result = await runProve(ctx, issue(n), dir, { branch, gated: sha }, brief);
      return { result, ctx, dir, ...seen };
    } finally {
      ENGINES.fixture.command = original;
    }
  }

  it('hands the prover an empty staging directory outside the lane, and removes it with the turn', async () => {
    const { result, ctx, dir, staging, there, prompt } = await stagedTurn(
      36,
      { kind: 'handoff', text: 'h' },
      { verdict: 'proved', pr: 360 },
    );
    expect(result.verdict).toBe('proved');
    expect(there).toBe(true);
    expect(dirname(staging)).toBe(ctx.runDir);
    expect(staging.startsWith(dir)).toBe(false);
    expect(prompt).not.toMatch(/\{\{[A-Z_]+\}\}/);
    // The receipt staged there is gone with the directory, and the lane holds nothing a review refuses.
    expect(existsSync(staging)).toBe(false);
    expect(dirtyPaths(ctx, dir)).toEqual([]);
  });

  it('removes the staging directory when the prover crashes, and on a proof-only turn', async () => {
    const crashed = await stagedTurn(37, { kind: 'handoff', text: 'h' }, null);
    expect(crashed.result.verdict).toBe('failed');
    expect(crashed.there).toBe(true);
    expect(existsSync(crashed.staging)).toBe(false);

    const proofOnly = await stagedTurn(
      38,
      { kind: 'proof-only', text: 'h', base },
      { verdict: 'needs-human', reason: 'no eligible account' },
    );
    expect(proofOnly.result.verdict).toBe('needs-human');
    expect(proofOnly.there).toBe(true);
    expect(dirname(proofOnly.staging)).toBe(proofOnly.ctx.runDir);
    expect(proofOnly.prompt).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(existsSync(proofOnly.staging)).toBe(false);
  });

  it('refuses a proof pinned to any other head: it describes a tree nobody will review', async () => {
    const dir = lane(31);
    code(dir, 'fix/thirtyone-31');
    const answer = answerFile('proved-31', {
      issue: 31,
      verdict: 'proved',
      reason: 'proved',
      pr: 310,
      sha: base,
    });
    const result = await runProve(
      context(new FakeTracker(BOT), answer),
      issue(31),
      dir,
      { branch: 'fix/thirtyone-31', gated: base },
      { kind: 'handoff', text: 'h' },
    );
    expect(result.verdict).toBe('failed');
  });

  it('refuses a proof of a head the remote does not hold', async () => {
    const dir = lane(33);
    const sha = code(dir, 'fix/thirtythree-33', false);
    const answer = answerFile('proved-33', {
      issue: 33,
      verdict: 'proved',
      reason: 'proved',
      pr: 330,
      sha,
    });
    const result = await runProve(
      context(new FakeTracker(BOT), answer),
      issue(33),
      dir,
      { branch: 'fix/thirtythree-33', gated: sha },
      { kind: 'handoff', text: 'h' },
    );
    expect(result.verdict).toBe('failed');
    expect(result.reason).toContain('is not there');
  });

  it('refuses an unprovable that tells the coder nothing to fix', async () => {
    const dir = lane(32);
    const sha = code(dir, 'fix/thirtytwo-32');
    const answer = answerFile('unprovable-32', { issue: 32, verdict: 'unprovable', reason: 'no' });
    const result = await runProve(
      context(new FakeTracker(BOT), answer),
      issue(32),
      dir,
      { branch: 'fix/thirtytwo-32', gated: sha },
      { kind: 'handoff', text: 'h' },
    );
    expect(result.verdict).toBe('failed');
  });
});

describe('the lane prompts', () => {
  const prompts = {
    code: readFileSync(
      join(import.meta.dir, '..', '..', 'code-github-issue', 'prompts', 'code.md'),
      'utf8',
    ),
    prove: readFileSync(
      join(import.meta.dir, '..', '..', 'prove-github-issue', 'prompts', 'prove.md'),
      'utf8',
    ),
  };
  for (const [name, text] of Object.entries(prompts)) {
    it(`${name}.md tells its seat never to chase the base: staying current is the driver's, at the seams`, () => {
      expect(text).not.toMatch(/git merge(?!-base)/);
      expect(text).not.toContain('git fetch {{REMOTE}} {{BASE_BRANCH}}');
      expect(text).toMatch(/do not chase it/);
    });
  }
  it('prove.md requires the deciding run record and evidence in addition to it', () => {
    expect(prompts.prove).toContain('{{GATE}}');
    expect(prompts.prove).toContain('{{CI_COVERAGE}}');
    for (const field of ['"gateRun"', '"command"', '"sha"', '"exitCode"', '"environment"'])
      expect(prompts.prove).toContain(field);
    expect(prompts.prove).toContain(
      'Where the gate section names CI variables the run had set, list their\nnames in `environment`; where it names none, leave `environment` out.',
    );
    expect(prompts.prove).toContain(
      '`gateRun` is required whenever the gate section names a deciding command',
    );
    expect(prompts.prove).toContain(
      "Focused evidence comes in addition to the deciding command's run, never instead of it.",
    );
  });
  it('both prover prompts name the staging directory, and tell the seat never to stage in the lane', () => {
    const proveOnly = readFileSync(
      join(import.meta.dir, '..', '..', 'prove-github-issue', 'prompts', 'prove-only.md'),
      'utf8',
    );
    for (const text of [prompts.prove, proveOnly]) {
      expect(text).toContain('`{{STAGING}}` is an empty directory outside every checkout');
      expect(text).toContain('Never stage in');
      expect(text).toContain('The driver deletes the staging directory when your turn ends');
    }
  });
  it('code.md never asks its seat to prove or open a pull request, and prove.md never to push to the branch', () => {
    expect(prompts.code).not.toContain('gh pr create');
    expect(prompts.code).not.toContain('prove-work-on-github');
    expect(prompts.prove).toContain('You push nothing to `{{BRANCH}}`');
  });
});

describe('a proof-only issue: nothing to code, so the prover takes it with no branch and no pull request', () => {
  const PROOF =
    'Row A28 passed live.\n\nReceipt: https://github.com/o/lanes/raw/abc/evidence/a28.txt';

  /** What a prover that verified the base it was handed writes: the commit its lane holds. */
  const NAME_THE_LANE = 'sed -i "s/@LANE@/$(git rev-parse HEAD)/" loop-proof.json';
  const PROVED = { verdict: 'proved', reason: 'the live pass held', sha: '@LANE@' };

  /**
   * The worker seat's two turns, each with its own answer beside the seat's: the coder's mark, then
   * the prover's verdict. A turn may also do lane work, which is how a seat that breaks its brief is
   * played: `coder` runs in the lane after the mark is written, `prover` after the verdict is.
   */
  function seatAnswers(
    n: number,
    prover: object | null,
    work: { coder?: string; prover?: string } = {},
  ): string {
    const answer = answerFile(`proof-only-${n}`, { issue: n, verdict: 'failed', reason: 'unused' });
    writeFileSync(
      answer.replace(/\.json$/, '.coder.json'),
      JSON.stringify({
        issue: n,
        verdict: 'proof-only',
        reason: 'the issue asks for a live pass and no change',
        handoff: 'run the live pass for row A28 on a disposable document',
      }),
    );
    if (work.coder) writeFileSync(answer.replace(/\.json$/, '.coder.sh'), work.coder);
    // A prover with no answer leaves a file that is not JSON: a verdict the driver cannot read.
    writeFileSync(
      answer.replace(/\.json$/, '.prover.json'),
      prover ? JSON.stringify(prover) : 'not json',
    );
    writeFileSync(
      answer.replace(/\.json$/, '.prover.sh'),
      [NAME_THE_LANE, work.prover ?? ''].join('\n'),
    );
    return answer;
  }

  /** Runs the whole pipeline on issue `n`, with `gh pr list` answered as empty and every pull request write recorded. */
  async function fix(
    n: number,
    prover: object | null,
    agree: boolean,
    work: { coder?: string; prover?: string; attempts?: number } = {},
  ) {
    const spent = work.attempts ? [{ name: `loop/attempts: ${work.attempts}` }] : [];
    const io = new FakeTracker(BOT, [fakeIssue(n, { labels: spent })]);
    const write = io.write.bind(io);
    const pullWrites: string[] = [];
    io.write = (op) => (op.argv[1] === 'pr' ? void pullWrites.push(op.description) : write(op));
    const ctx = context(io, seatAnswers(n, prover, work));
    ctx.seats.confirmer = {
      engine: 'fixture2',
      model: answerFile(`proof-only-confirm-${n}`, { issue: n, agree, reason: 'read the receipt' }),
    };
    const lanes: string[] = [];
    const lines: string[] = [];
    ctx.onLane = (event) => void lanes.push(event.lane);
    ctx.log = (line: string) => lines.push(line);
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) =>
      args[0] === 'gh'
        ? { exitCode: 0, stdout: Buffer.from('[]'), stderr: Buffer.from('') }
        : original(args, opts as Parameters<typeof Bun.spawnSync>[1])) as typeof Bun.spawnSync);
    try {
      const outcome = await fixIssue(ctx, { ...issue(n), labels: [...issue(n).labels, ...spent] });
      return { outcome, io, lanes, pullWrites, said: lines.join('\n') };
    } finally {
      spy.mockRestore();
    }
  }
  const labels = (io: FakeTracker, n: number) => io.view(n)?.labels.map((l) => l.name) ?? [];
  const turns = (said: string, seat: string, n: number) =>
    (said.match(new RegExp(`running ${seat} on #${n}`, 'g')) ?? []).length;

  it('skips coding, proves, and closes the issue with the proof once another maker confirms it', async () => {
    const { outcome, io, lanes, pullWrites, said } = await fix(
      501,
      { issue: 501, ...PROVED, closeComment: PROOF },
      true,
    );
    expect(outcome).toEqual({ outcome: 'closed', reason: 'the live pass held' });
    expect(lanes).toEqual(['D1', 'D2', 'A3', 'T2']);
    const node = io.view(501);
    expect(node?.state).toBe('CLOSED');
    expect(node?.stateReason).toBe('COMPLETED');
    const close = node?.comments.find((c) => c.body.startsWith('<!-- loop-close verdict=proved'));
    expect(close?.body).toBe(
      `<!-- loop-close verdict=proved by=worker -->\n${PROOF}\n\nIndependently re-checked: read the receipt`,
    );
    // No change was coded: nothing was announced, no pull request was touched, and the lane is gone.
    expect(node?.comments.some((c) => c.body.includes('loop-step'))).toBe(false);
    expect(pullWrites).toEqual([]);
    expect(said).toContain('running prover on #501');
    expect(existsSync(join(repo, 'wt', 'issue-501'))).toBe(false);
    expect(git(repo, 'ls-remote', '--heads', 'origin', 'refs/heads/fix/*-501')).toBe('');
  }, 30_000);

  it('holds for a person, with both opinions, a proof another maker does not accept', async () => {
    const { outcome, io } = await fix(502, { issue: 502, ...PROVED, closeComment: PROOF }, false);
    expect(outcome.outcome).toBe('handed-off');
    const node = io.view(502);
    expect(node?.state).toBe('OPEN');
    expect(node?.labels.map((l) => l.name)).toContain('needs-human');
    expect(
      node?.comments.some((c) =>
        c.body.includes(
          "The worker judged this `proved` (the live pass held); another maker's model disagreed: read the receipt.",
        ),
      ),
    ).toBe(true);
  }, 30_000);

  it('holds for a person, with the reason, a verification the prover cannot run', async () => {
    const reason =
      'no account the conventions name for live passes has credentials on this machine';
    const { outcome, io, lanes } = await fix(
      503,
      { issue: 503, verdict: 'needs-human', reason },
      true,
    );
    expect(outcome).toEqual({ outcome: 'handed-off', reason });
    expect(lanes).toEqual(['D1', 'D2', 'H2']);
    const node = io.view(503);
    expect(node?.state).toBe('OPEN');
    expect(node?.labels.map((l) => l.name)).toContain('needs-human');
    expect(node?.comments.some((c) => c.body.includes(reason))).toBe(true);
  }, 30_000);

  it('holds for a person a verification that ran and failed: there is no coder to send it back to', async () => {
    const { outcome, io, said } = await fix(
      504,
      {
        issue: 504,
        verdict: 'unprovable',
        reason: 'the pass failed',
        brief: 'replace_image returned 400 on the object insert_inline_image created',
      },
      true,
    );
    expect(outcome.outcome).toBe('handed-off');
    expect(outcome.reason).toBe(
      'The verification this proof-only issue asks for ran and did not show what the issue says: replace_image returned 400 on the object insert_inline_image created',
    );
    const node = io.view(504);
    expect(node?.state).toBe('OPEN');
    expect(node?.labels.map((l) => l.name)).toEqual(
      expect.arrayContaining(['needs-human', 'loop/coded-by: fixture']),
    );
    // One coder turn and one prover turn: a refused proof-only pass never codes again.
    expect(said.match(/running coder on #504/g)).toHaveLength(1);
    expect(said.match(/running prover on #504/g)).toHaveLength(1);
  }, 30_000);

  it('keeps the issue open when the coder changed its lane and then said nothing needs changing', async () => {
    // Each coder contradicts its own mark a different way: a commit, a branch, an edit to a tracked file.
    const commit = [
      'git switch -q -c fix/stray-505',
      'echo stray > stray.txt',
      'git add stray.txt',
      'git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q -m "fix: stray"',
    ].join('\n');
    for (const [n, coder, why] of [
      [
        505,
        commit,
        /is no longer the base it was handed: it is at [0-9a-f]{12}, not at [0-9a-f]{12}$/,
      ],
      [506, 'git switch -q -c fix/empty-506', /it is on the branch fix\/empty-506, not detached$/],
      [507, 'echo edited >> a.txt', /it holds changes to tracked files \(a\.txt\)$/],
    ] as const) {
      const { outcome, io, lanes, said } = await fix(
        n,
        { issue: n, ...PROVED, closeComment: PROOF },
        true,
        { coder },
      );
      expect(outcome.outcome).toBe('failed');
      expect(outcome.reason).toMatch(why);
      // The prover never ran, nothing was confirmed or closed, and the attempt is counted.
      expect(lanes).toEqual(['D1', 'B1']);
      expect(turns(said, 'prover', n)).toBe(0);
      expect(turns(said, 'confirmer', n)).toBe(0);
      expect(io.view(n)?.state).toBe('OPEN');
      expect(io.view(n)?.comments.some((c) => c.body.includes('loop-close'))).toBe(false);
      expect(labels(io, n)).toContain('loop/attempts: 1');
    }
  }, 90_000);

  it('keeps the issue open when the prover proved another commit, or left the lane changed', async () => {
    const other = await fix(
      508,
      { issue: 508, ...PROVED, sha: 'c'.repeat(40), closeComment: PROOF },
      true,
    );
    expect(other.outcome.outcome).toBe('failed');
    expect(other.outcome.reason).toContain(
      `proved cccccccccccc, but the base this proof-only issue was handed is ${git(repo, 'rev-parse', 'origin/main').slice(0, 12)}`,
    );
    const edited = await fix(509, { issue: 509, ...PROVED, closeComment: PROOF }, true, {
      prover: 'echo edited >> a.txt',
    });
    expect(edited.outcome.outcome).toBe('failed');
    expect(edited.outcome.reason).toContain(
      'proved a proof-only issue on a lane that is no longer the base it was handed: it holds changes to tracked files (a.txt)',
    );
    for (const { io, lanes, said } of [other, edited]) {
      const n = lanes === other.lanes ? 508 : 509;
      expect(lanes).toEqual(['D1', 'D2', 'B1']);
      expect(turns(said, 'confirmer', n)).toBe(0);
      expect(io.view(n)?.state).toBe('OPEN');
      expect(labels(io, n)).toContain('loop/attempts: 1');
    }
  }, 60_000);

  it('returns to Ready a prover turn that failed or left no readable verdict, while attempts remain', async () => {
    for (const [n, prover, why] of [
      [
        520,
        { issue: 520, verdict: 'failed', reason: 'the pass crashed midway' },
        'the pass crashed midway',
      ],
      [521, null, 'no verdict from the prover'],
    ] as const) {
      const { outcome, io, lanes, said } = await fix(n, prover, true);
      expect(outcome.outcome).toBe('failed');
      expect(outcome.reason).toContain(why);
      expect(lanes).toEqual(['D1', 'D2', 'B1']);
      expect(labels(io, n)).toContain('loop/attempts: 1');
      expect(labels(io, n).some((l) => l.startsWith('loop/dlq'))).toBe(false);
      expect(io.view(n)?.state).toBe('OPEN');
      expect(turns(said, 'confirmer', n)).toBe(0);
    }
  }, 60_000);

  it('dead-letters a prover turn that failed or left no readable verdict on the last attempt', async () => {
    for (const [n, prover] of [
      [522, { issue: 522, verdict: 'failed', reason: 'the pass crashed midway' }],
      [523, null],
    ] as const) {
      const { outcome, io, lanes } = await fix(n, prover, true, { attempts: 2 });
      expect(outcome.outcome).toBe('dlq');
      expect(outcome.reason).toContain('work dead letter: The worker failed 3 times on this issue');
      expect(lanes).toEqual(['D1', 'D2', 'Q3']);
      expect(labels(io, n)).toContain('loop/dlq: work');
      expect(io.view(n)?.state).toBe('OPEN');
    }
  }, 60_000);

  it('believes the mark only from a first attempt that says what must be shown', async () => {
    const marked = (n: number, handoff?: string) =>
      answerFile(`mark-${n}`, {
        issue: n,
        verdict: 'proof-only',
        reason: 'live pass only',
        handoff,
      });
    const first = await runCode(
      context(new FakeTracker(BOT), marked(510, 'run the live pass')),
      issue(510),
      lane(510),
      2,
      { kind: 'first' },
    );
    expect(first).toMatchObject({ verdict: 'proof-only', handoff: 'run the live pass' });

    const silent = await runCode(
      context(new FakeTracker(BOT), marked(511, ' ')),
      issue(511),
      lane(511),
      2,
      { kind: 'first' },
    );
    expect(silent.verdict).toBe('failed');
    expect(silent.reason).toContain('proof-only without a hand-off');

    const dir = lane(512);
    code(dir, 'fix/x-512');
    const revised = await runCode(
      context(new FakeTracker(BOT), marked(512, 'run the live pass')),
      issue(512),
      dir,
      2,
      { kind: 'revision', branch: 'fix/x-512', text: 'the objection' },
    );
    expect(revised.verdict).toBe('failed');
    expect(revised.reason).toContain(
      'proof-only on branch fix/x-512, which already holds a change',
    );
  });

  it('gives the prover its own prompt, and believes proved only when it carries the proof to post', async () => {
    const dir = lane(513);
    const prove = (answer: string) =>
      runProve(
        context(new FakeTracker(BOT), answer),
        issue(513),
        dir,
        { branch: '', gated: '' },
        { kind: 'proof-only', text: 'run the live pass', base: git(dir, 'rev-parse', 'HEAD') },
      );
    const original = ENGINES.fixture.command;
    let prompt = '';
    ENGINES.fixture.command = (cwd, text, model) => {
      prompt = text;
      return original(cwd, text, model);
    };
    try {
      const proved = await prove(
        answerFile('proved-513', {
          issue: 513,
          verdict: 'proved',
          reason: 'held',
          sha: git(dir, 'rev-parse', 'HEAD'),
          pr: 9,
          branch: 'fix/invented-513',
          closeComment: PROOF,
        }),
      );
      // A pull request or a branch the prover names on this route is not a fact, so neither is kept.
      expect(proved).toMatchObject({ verdict: 'proved', closeComment: PROOF });
      expect(proved.pr).toBeUndefined();
      expect(proved.branch).toBeUndefined();
    } finally {
      ENGINES.fixture.command = original;
    }
    expect(prompt).toContain('This issue is **proof-only**');
    expect(prompt).toContain(`detached at \`${git(dir, 'rev-parse', 'HEAD')}\``);
    expect(prompt).toContain('run the live pass');
    expect(prompt).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(prompt).not.toContain('gh pr create');
    expect(prompt).not.toMatch(/git merge(?!-base)/);

    const bare = await prove(
      answerFile('bare-513', { issue: 513, verdict: 'proved', reason: 'held', pr: 9 }),
    );
    expect(bare.verdict).toBe('failed');
    expect(bare.reason).toContain('proved a proof-only issue without the proof to post');
  });

  it("renders the proof confirmer's prompt with the proof and no placeholder left", async () => {
    const answer = answerFile('confirm-514', { issue: 514, agree: true, reason: 'checked' });
    const ctx = context(new FakeTracker(BOT, [fakeIssue(514)]), 'unused');
    ctx.seats.confirmer = { engine: 'fixture2', model: answer };
    const original = ENGINES.fixture2.command;
    let prompt = '';
    ENGINES.fixture2.command = (cwd, text, model) => {
      prompt = text;
      return original(cwd, text, model);
    };
    try {
      const confirmed = await confirmWorkerClose(
        ctx,
        issue(514),
        { issue: 514, verdict: 'proved', reason: 'held', closeComment: PROOF },
        () => {},
      );
      expect(confirmed).toMatchObject({ agree: true, reason: 'checked' });
    } finally {
      ENGINES.fixture2.command = original;
    }
    expect(prompt).toContain('This issue is proof-only');
    expect(prompt).toContain(PROOF);
    expect(prompt).toContain('Do not run the verification\nagain');
    // `gh api` takes no -R: a receipt is read from the repository-qualified contents endpoint, raw.
    expect(prompt).toContain(
      '`gh api "repos/o/lanes/contents/<path>?ref=<sha>" -H "Accept: application/vnd.github.raw+json"`',
    );
    expect(prompt).not.toMatch(/gh api\s+-R/);
    expect(prompt).not.toMatch(/\{\{[A-Z_]+\}\}/);
  });
});

describe("the git commands the driver spawns itself in a lane carry the lane's binding", () => {
  /** What each git process `act` spawned was handed, for those whose arguments begin with `words`. */
  async function spawnedGit(words: string[], act: () => unknown) {
    const spawned = spyOn(Bun, 'spawnSync');
    try {
      await act();
      return spawned.mock.calls
        .filter(
          ([argv]) =>
            Array.isArray(argv) &&
            argv[0] === 'git' &&
            words.every((word, at) => argv[at + 1] === word),
        )
        .map(([, options]) => options as { cwd?: string; env?: Record<string, string> });
    } finally {
      spawned.mockRestore();
    }
  }
  /** What a git process bound to the lane at `dir` is handed: the three paths of its registration. */
  const boundTo = (dir: string) => ({
    cwd: dir,
    env: {
      GIT_WORK_TREE: canonicalPath(dir),
      GIT_DIR: join(canonicalPath(repo), '.git', 'worktrees', basename(dir)),
      GIT_COMMON_DIR: join(canonicalPath(repo), '.git'),
    },
  });

  it("binds the coder stage's read of the remote branch", async () => {
    const dir = lane(2960);
    const sha = code(dir, 'fix/bound-2960');
    const answer = answerFile('coded-2960', {
      issue: 2960,
      verdict: 'coded',
      reason: 'done',
      branch: 'fix/bound-2960',
      sha,
      gated: sha,
      handoff: 'h',
    });
    let verdict = '';
    const reads = await spawnedGit(['ls-remote', '--heads'], async () => {
      const result = await runCode(context(new FakeTracker(BOT), answer), issue(2960), dir, 2, {
        kind: 'first',
      });
      verdict = result.verdict;
    });
    expect(verdict).toBe('coded');
    expect(reads).toMatchObject([boundTo(dir)]);
  });

  it("refuses the coder stage's read in a lane whose .git was replaced, and runs nothing there", async () => {
    const dir = lane(2964);
    const sha = code(dir, 'fix/bound-2964');
    const answer = answerFile('coded-2964', {
      issue: 2964,
      verdict: 'coded',
      reason: 'done',
      branch: 'fix/bound-2964',
      sha,
      gated: sha,
      handoff: 'h',
    });
    // A second repository whose remote names a command git runs to read it.
    const other = join(scratch, 'other-2964');
    const marker = join(scratch, 'other-2964.ran');
    git(scratch, 'clone', '-q', repo, other);
    git(other, 'config', 'remote.origin.uploadpack', `touch '${marker}'; false`);
    // The pointer is replaced after the lane's head is read and before the remote is.
    const real = Bun.spawnSync;
    const spawned = spyOn(Bun, 'spawnSync').mockImplementation(((
      argv: string[],
      options: object,
    ) => {
      const answered = real(argv, options);
      if (argv.join(' ') === 'git rev-parse HEAD')
        writeFileSync(join(dir, '.git'), `gitdir: ${join(other, '.git')}\n`);
      return answered;
    }) as typeof Bun.spawnSync);
    try {
      await expect(
        runCode(context(new FakeTracker(BOT), answer), issue(2964), dir, 2, { kind: 'first' }),
      ).rejects.toThrow(/will not run git in .*issue-2964: its \.git points at .*other-2964/);
    } finally {
      spawned.mockRestore();
    }
    expect(existsSync(marker)).toBe(false);
    // The control: the same read, left to find the repository itself, runs the other one's command.
    Bun.spawnSync(['git', 'ls-remote', '--heads', 'origin', 'refs/heads/fix/bound-2964'], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(existsSync(marker)).toBe(true);
  });

  it("binds the prover stage's read of the remote branch", async () => {
    const dir = lane(2961);
    const sha = code(dir, 'fix/bound-2961');
    const answer = answerFile('proved-2961', {
      issue: 2961,
      verdict: 'proved',
      reason: 'proved',
      pr: 2961,
      sha,
    });
    let verdict = '';
    const reads = await spawnedGit(['ls-remote', '--heads'], async () => {
      const result = await runProve(
        context(new FakeTracker(BOT), answer),
        issue(2961),
        dir,
        { branch: 'fix/bound-2961', gated: sha },
        { kind: 'handoff', text: 'h' },
      );
      verdict = result.verdict;
    });
    expect(verdict).toBe('proved');
    expect(reads).toMatchObject([boundTo(dir)]);
  });

  it('binds the placement question whether the announced commit is already in the base', async () => {
    const sha = code(lane(2962), 'fix/bound-2962');
    const fresh = lane(29620);
    const io = new FakeTracker(BOT, [fakeIssue(2962)]);
    io.comment(
      2962,
      BOT,
      codedComment(
        'run-1',
        { branch: 'fix/bound-2962', sha, gated: sha, touches: [], maker: 'openai' },
        'h',
      ),
    );
    const asked = await spawnedGit(['merge-base', '--is-ancestor', sha], () =>
      placeWork(context(io, 'unused'), issue(2962), fresh, () => {}),
    );
    // The same question is asked once more in the main checkout, of the local branch's tip.
    expect(asked.filter((options) => options.cwd === fresh)).toMatchObject([boundTo(fresh)]);
  });

  it("binds the read of the branch a dead lane's HEAD names, before that lane is detached", async () => {
    const here = join(repo, 'wt', 'issue-2965');
    const held = join(repo, 'wt', 'issue-2965-before');
    git(repo, 'worktree', 'add', '-q', '--detach', held, 'origin/main');
    code(held, 'fix/bound-2965');
    const ctx = context(new FakeTracker(BOT, [fakeIssue(2965)]), 'unused');
    const read = await spawnedGit(['symbolic-ref', '-q', 'HEAD'], () =>
      releaseBranch(ctx, 2965, 'fix/bound-2965', here),
    );
    expect(read).toMatchObject([boundTo(held)]);
    expect(git(held, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  });

  it('proves a lane its own for reuse, for a branch it holds, and for removal with every git run there bound', async () => {
    const dir = lane(2966);
    const held = join(repo, 'wt', 'issue-2966-before');
    git(repo, 'worktree', 'add', '-q', '--detach', held, 'origin/main');
    code(held, 'fix/bound-2966');
    const ctx = context(new FakeTracker(BOT, [fakeIssue(2966)]), 'unused');
    let removed = false;
    const ran = await spawnedGit([], () => {
      expect(worktreeFor(ctx, 2966)).toBe(dir);
      releaseBranch(ctx, 2966, 'fix/bound-2966', dir);
      removed = removeLane(ctx, 2966, held);
    });
    expect(removed).toBe(true);
    // Reuse reads the lane's status; the release reads the holder's HEAD and detaches it.
    const inPrimary = ran.filter((options) => options.cwd === dir);
    const inHolder = ran.filter((options) => options.cwd === held);
    expect(inPrimary.length).toBeGreaterThan(0);
    expect(inHolder.length).toBeGreaterThan(1);
    expect(inPrimary).toMatchObject(inPrimary.map(() => boundTo(dir)));
    expect(inHolder).toMatchObject(inHolder.map(() => boundTo(held)));
    // No git process stood anywhere else below the lanes' root, either.
    expect(
      ran.filter(
        (options) =>
          options.cwd !== dir && options.cwd !== held && options.cwd !== canonicalPath(repo),
      ),
    ).toEqual([]);
  });

  it('refuses a foreign checkout standing at a registered lane path from its files, with no git run in it', async () => {
    const ctx = (n: number) => context(new FakeTracker(BOT, [fakeIssue(n)]), 'unused');
    const admin = (n: number) => join(canonicalPath(repo), '.git', 'worktrees', `issue-${n}`);
    /** The refusal reuse gives for the lane, and every git process run in the lane to reach it. */
    const refused = async (n: number, dir: string) => {
      let why = '';
      const ran = await spawnedGit([], () => {
        try {
          worktreeFor(ctx(n), n);
        } catch (error) {
          why = (error as Error).message;
        }
      });
      expect(ran.filter((options) => options.cwd === dir)).toEqual([]);
      // Cleanup reads the same rule, and leaves what it cannot prove.
      expect(removeLane(ctx(n), n, dir)).toBe(false);
      expect(existsSync(dir)).toBe(true);
      return why;
    };
    const notItsOwn = "it is not verifiably this repository's worktree: its .git";

    // Another repository, in the directory the registration still names.
    const clone = lane(2967);
    rmSync(clone, { recursive: true, force: true });
    git(scratch, 'clone', '-q', repo, clone);
    expect(await refused(2967, clone)).toContain(
      `${notItsOwn} is not a file naming a git directory, not at its registration ${admin(2967)}`,
    );

    // Another worktree of this repository, moved by hand into the registered path.
    const moved = lane(2968);
    const from = join(repo, 'wt', 'elsewhere-2968');
    git(repo, 'worktree', 'add', '-q', '--detach', from, 'origin/main');
    rmSync(moved, { recursive: true, force: true });
    renameSync(from, moved);
    expect(await refused(2968, moved)).toContain(
      `${notItsOwn} points at ${join(canonicalPath(repo), '.git', 'worktrees', 'elsewhere-2968')}, not at its registration ${admin(2968)}`,
    );

    // A pointer at the common directory, which would share the main checkout's HEAD and index.
    const shared = lane(2969);
    writeFileSync(join(shared, '.git'), `gitdir: ${join(canonicalPath(repo), '.git')}\n`);
    expect(await refused(2969, shared)).toContain(
      `${notItsOwn} points at ${join(canonicalPath(repo), '.git')}, not at its registration ${admin(2969)}`,
    );

    // A plain directory, which git left to itself would read as part of the main checkout.
    const plain = lane(2970);
    rmSync(join(plain, '.git'));
    expect(await refused(2970, plain)).toContain(
      `${notItsOwn} is not a file naming a git directory, not at its registration ${admin(2970)}`,
    );
  });

  it('does not release a branch from a holder whose .git was replaced, and runs no git in it', async () => {
    const here = join(repo, 'wt', 'issue-2971');
    const held = join(repo, 'wt', 'issue-2971-before');
    git(repo, 'worktree', 'add', '-q', '--detach', held, 'origin/main');
    code(held, 'fix/bound-2971');
    // A second repository standing on the same branch name, which the pointer now names.
    const other = join(scratch, 'other-2971');
    git(scratch, 'clone', '-q', repo, other);
    git(other, 'switch', '-q', '-c', 'fix/bound-2971');
    const pointer = readFileSync(join(held, '.git'), 'utf8');
    writeFileSync(join(held, '.git'), `gitdir: ${join(other, '.git')}\n`);
    const ctx = context(new FakeTracker(BOT, [fakeIssue(2971)]), 'unused');
    try {
      let why = '';
      const ran = await spawnedGit([], () => {
        try {
          releaseBranch(ctx, 2971, 'fix/bound-2971', here);
        } catch (error) {
          why = (error as Error).message;
        }
      });
      expect(why).toContain('not an abandoned lane of #2971');
      expect(ran.filter((options) => options.cwd === held)).toEqual([]);
      expect(git(other, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/bound-2971');
    } finally {
      writeFileSync(join(held, '.git'), pointer);
    }
    expect(git(held, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/bound-2971');
  });

  it('binds both processes of the net-change comparison around a catch-up', async () => {
    const dir = lane(2963);
    const sha = code(dir, 'fix/bound-2963');
    // The base moves by a file this work does not touch.
    const origin = git(repo, 'remote', 'get-url', 'origin');
    const before = git(origin, 'rev-parse', 'refs/heads/main');
    const mover = lane(29630);
    writeFileSync(join(mover, 'elsewhere.txt'), 'the base moved\n');
    git(mover, 'add', '.');
    git(mover, 'commit', '-q', '-m', 'the base moves');
    git(mover, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    try {
      const ctx = context(new FakeTracker(BOT, [fakeIssue(2963)]), 'unused');
      let caught: Awaited<ReturnType<typeof catchUp>> = null;
      const spawned = spyOn(Bun, 'spawnSync');
      try {
        caught = await catchUp(ctx, issue(2963), dir, sha, () => {}, 'in a test');
        const handed = (word: string) =>
          spawned.mock.calls
            .filter(([argv]) => Array.isArray(argv) && argv[0] === 'git' && argv[1] === word)
            .map(([, options]) => options as { cwd?: string })
            .filter((options) => options.cwd === dir);
        // Once before the merge and once after it, each a `diff` piped into a `patch-id`.
        expect(handed('patch-id')).toMatchObject([boundTo(dir), boundTo(dir)]);
        expect(
          spawned.mock.calls
            .filter(([argv]) => Array.isArray(argv) && String(argv[2]).includes('...'))
            .map(([, options]) => options),
        ).toMatchObject([boundTo(dir), boundTo(dir)]);
      } finally {
        spawned.mockRestore();
      }
      expect(caught).toMatchObject({ before: sha, overlap: [], netChangeIntact: true });
    } finally {
      git(origin, 'update-ref', 'refs/heads/main', before);
      git(repo, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    }
  });
});
