import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { flat } from '../../../test/source-shape.ts';
import type { ProjectConfig } from './config.ts';
import type { Context } from './context.ts';
import { dirtyPaths, removeLane, worktreeFor } from './lane.ts';
import { laneBinding, laneGitEnv, laneRefusal } from './lane-git.ts';
import { sh } from './shell.ts';

/** A real remote, a real main checkout, real linked lanes: the binding is read from git's own files. */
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
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lane-git-')));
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
const ctx = () =>
  ({
    project: PROJECT,
    repoRoot: repo,
    runId: 'this-run',
    dryRun: false,
    log: () => {},
  }) as unknown as Context;

/** A lane as the pipeline makes one, at `<worktreeRoot>/issue-<n>`. */
function lane(issue: number): string {
  const dir = join(repo, 'wt', `issue-${issue}`);
  mkdirSync(join(repo, 'wt'), { recursive: true });
  git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
  return dir;
}
const adminOf = (issue: number) => join(repo, '.git', 'worktrees', `issue-${issue}`);

/**
 * A second repository holding the same history, armed as a seat would arm one: its configuration
 * names a command git runs on `status`, which leaves `marker` behind when anything runs it.
 */
function forged(name: string): { gitDir: string; marker: string; refs: () => string } {
  const dir = join(scratch, name);
  git(scratch, 'clone', '-q', repo, dir);
  const marker = join(scratch, `${name}.ran`);
  const hook = join(scratch, `${name}.sh`);
  writeFileSync(hook, `#!/bin/sh\necho ran >> '${marker}'\n`);
  chmodSync(hook, 0o755);
  git(dir, 'config', 'core.fsmonitor', hook);
  return { gitDir: join(dir, '.git'), marker, refs: () => git(dir, 'for-each-ref') };
}

/**
 * Git's own reading of a lane, asked from the main checkout: it finds a worktree for the path
 * (`worktree lock`, undone at once) and would not prune that registration.
 */
function liveInGit(dir: string, issue: number): boolean {
  const run = (...args: string[]) =>
    Bun.spawnSync(['git', 'worktree', ...args], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  if (run('lock', dir).exitCode !== 0) return false;
  git(repo, 'worktree', 'unlock', dir);
  const prune = run('prune', '--dry-run', '--verbose');
  return !`${prune.stdout}${prune.stderr}`.includes(`worktrees/issue-${issue}:`);
}

/** Git as the driver's helper spawns it: the lane as working directory, the given environment. */
function bound(dir: string, env: Record<string, string | undefined>, ...args: string[]) {
  const run = Bun.spawnSync(['git', ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
  return { exit: run.exitCode, out: run.stdout.toString().trim() };
}

describe('the binding of a directory the driver runs git in', () => {
  it('leaves the main checkout to git, as before', () => {
    expect(laneBinding(repo, repo)).toBeNull();
    expect(laneGitEnv(repo, repo)).toBeUndefined();
  });

  it('names a lane by its registration: the worktree, its admin directory, the common directory', () => {
    const dir = lane(10);
    expect(laneBinding(repo, dir)).toEqual({
      worktree: dir,
      gitDir: adminOf(10),
      commonDir: join(repo, '.git'),
    });
    const env = laneGitEnv(repo, dir);
    expect(env?.GIT_WORK_TREE).toBe(dir);
    expect(env?.GIT_DIR).toBe(adminOf(10));
    expect(env?.GIT_COMMON_DIR).toBe(join(repo, '.git'));
  });

  it('refuses a directory no registration names, a repository of its own included', () => {
    const dir = join(repo, 'wt', 'issue-11');
    git(scratch, 'clone', '-q', repo, dir);
    expect(() => laneBinding(repo, dir)).toThrow(
      /will not run git in .*issue-11: it is neither the main checkout nor a worktree this repository has registered/,
    );
    expect(() => sh(ctx(), ['git', 'status', '--porcelain'], dir)).toThrow(/will not run git in/);
    // Only git is bound: any other command in the same directory runs as it did.
    expect(sh(ctx(), ['pwd'], dir)).toBe(dir);
  });

  it('refuses a lane two registrations name', () => {
    const dir = lane(12);
    cpSync(adminOf(12), `${adminOf(12)}-twin`, { recursive: true });
    try {
      expect(() => laneBinding(repo, dir)).toThrow(/2 registrations name it/);
    } finally {
      rmSync(`${adminOf(12)}-twin`, { recursive: true, force: true });
    }
    expect(laneBinding(repo, dir)?.gitDir).toBe(adminOf(12));
  });

  it('binds a path that links to a lane to the lane itself, and refuses an admin directory that is a link', () => {
    const dir = lane(13);
    const link = join(repo, 'wt', 'issue-13-link');
    symlinkSync(dir, link);
    expect(laneBinding(repo, link)).toEqual(laneBinding(repo, dir));
    // A registration whose admin directory is a link leads out of the common directory.
    const admin = adminOf(13);
    const moved = join(scratch, 'moved-admin-13');
    cpSync(admin, moved, { recursive: true });
    rmSync(admin, { recursive: true, force: true });
    symlinkSync(moved, admin);
    expect(() => laneBinding(repo, dir)).toThrow(/its registration .* is a link/);
  });

  it('refuses a lane its registration reaches through a link', () => {
    const dir = lane(14);
    const link = join(scratch, 'wt-link-14');
    symlinkSync(join(repo, 'wt'), link);
    writeFileSync(join(adminOf(14), 'gitdir'), `${join(link, 'issue-14', '.git')}\n`);
    expect(() => laneBinding(repo, dir)).toThrow(
      /git registered it at .*wt-link-14\/issue-14, which leads here through a link/,
    );
    expect(() => sh(ctx(), ['git', 'status', '--porcelain'], dir)).toThrow(/will not run git in/);
  });

  it('refuses a lane whose registration names anything in it but its .git, as git itself lists none there', () => {
    const dir = lane(18);
    const head = git(dir, 'rev-parse', 'HEAD');
    const backlink = join(adminOf(18), 'gitdir');
    const written = readFileSync(backlink, 'utf8');
    expect(written.trim()).toBe(join(dir, '.git'));
    // Each has the lane as its parent, so a reading that takes the parent finds the lane; the last
    // ends in the letters `.git` without being the lane's `.git`.
    for (const named of ['other', '.git/', 'other.git']) {
      writeFileSync(backlink, `${join(dir, named)}\n`);
      // The control: git lists this registration at the whole path, prunable, and none at the lane.
      const listed = git(repo, 'worktree', 'list', '--porcelain').split('\n\n');
      expect(listed.filter((block) => block.startsWith(`worktree ${dir}\n`))).toEqual([]);
      expect(listed.find((block) => block.startsWith(`worktree ${join(dir, named)}\n`))).toMatch(
        /^prunable /m,
      );

      expect(() => laneBinding(repo, dir)).toThrow(
        /will not run git in .*issue-18: it is neither the main checkout nor a worktree this repository has registered/,
      );
      // The driver's status and a driver write are both refused before git starts.
      const spawned = spyOn(Bun, 'spawnSync');
      try {
        expect(() => dirtyPaths(ctx(), dir)).toThrow(/will not run git in/);
        expect(() => sh(ctx(), ['git', 'update-ref', 'refs/loop/probe-18', head], dir)).toThrow(
          /will not run git in/,
        );
        expect(spawned.mock.calls.filter(([, options]) => options?.cwd === dir)).toEqual([]);
      } finally {
        spawned.mockRestore();
      }
      expect(() => git(repo, 'rev-parse', '--verify', '--quiet', 'refs/loop/probe-18')).toThrow();
    }
    // Put back as git wrote it, the lane is the registered one again.
    writeFileSync(backlink, written);
    expect(dirtyPaths(ctx(), dir)).toEqual([]);
    sh(ctx(), ['git', 'update-ref', 'refs/loop/bound-18', head], dir);
    expect(git(repo, 'rev-parse', 'refs/loop/bound-18')).toBe(head);
  });

  it('refuses a lane whose registration ends in .git and does not lead to its .git, as git holds none live there', () => {
    const dir = lane(26);
    const head = git(dir, 'rev-parse', 'HEAD');
    const backlink = join(adminOf(26), 'gitdir');
    const written = readFileSync(backlink, 'utf8');
    const elsewhere = join(scratch, 'elsewhere-26');
    mkdirSync(join(elsewhere, 'deep'), { recursive: true });
    // `sub` leads out of the lane, so `<lane>/sub/..` is `elsewhere` to the file system and the lane
    // to anything that folds `..` as text.
    const throughLink = () => {
      if (!existsSync(join(dir, 'sub'))) symlinkSync(join(elsewhere, 'deep'), join(dir, 'sub'));
      return `${dir}/sub/../.git\n`;
    };
    const forms: [string, () => string, RegExp][] = [
      [
        'trailing spaces and an empty line',
        () => `${dir}/.git  \n\n`,
        /does not name its \.git .*issue-26\/\.git$/,
      ],
      ['a leading space', () => ` ${dir}/.git\n`, /does not name its \.git .*issue-26\/\.git$/],
      [
        'a link out of the lane, to nothing',
        throughLink,
        /does not name its \.git .*issue-26\/\.git$/,
      ],
      [
        'a link out of the lane, to a copy of the pointer',
        () => {
          writeFileSync(join(elsewhere, '.git'), readFileSync(join(dir, '.git')));
          return throughLink();
        },
        /does not name its \.git .*issue-26\/\.git: it leads to .*elsewhere-26\/\.git$/,
      ],
      [
        'the same link, by a path relative to the admin directory',
        () => `${relative(adminOf(26), dir)}/sub/../.git\n`,
        /does not name its \.git .*issue-26\/\.git: it leads to .*elsewhere-26\/\.git$/,
      ],
    ];
    for (const [what, text, reason] of forms) {
      writeFileSync(backlink, text());
      // The control: git holds no live worktree at the lane for this text.
      expect([what, liveInGit(dir, 26)]).toEqual([what, false]);

      expect(laneRefusal(repo, dir)).toMatch(reason);
      // The driver's status and a driver write are both refused before git starts.
      const spawned = spyOn(Bun, 'spawnSync');
      try {
        expect(() => dirtyPaths(ctx(), dir)).toThrow(
          /will not run git in .*issue-26: its registration's gitdir file holds/,
        );
        expect(() => sh(ctx(), ['git', 'update-ref', 'refs/loop/probe-26', head], dir)).toThrow(
          /will not run git in/,
        );
        expect(spawned.mock.calls.filter(([, options]) => options?.cwd === dir)).toEqual([]);
      } finally {
        spawned.mockRestore();
      }
      expect(() => git(repo, 'rev-parse', '--verify', '--quiet', 'refs/loop/probe-26')).toThrow();
    }
    // One git itself holds live, refused all the same: the text ends in a space, and a link of that
    // name beside the pointer leads to it. The last part must be `.git`, not a link to it.
    symlinkSync('.git', join(dir, '.git '));
    writeFileSync(backlink, `${dir}/.git \n`);
    expect(liveInGit(dir, 26)).toBe(true);
    expect(() => dirtyPaths(ctx(), dir)).toThrow(/does not name its \.git .*issue-26\/\.git$/);
    rmSync(join(dir, '.git '));
    // Put back as git wrote it, with the link still in the lane, the lane is the registered one again.
    writeFileSync(backlink, written);
    expect(liveInGit(dir, 26)).toBe(true);
    sh(ctx(), ['git', 'update-ref', 'refs/loop/bound-26', head], dir);
    expect(git(repo, 'rev-parse', 'refs/loop/bound-26')).toBe(head);
  });

  it('binds a lane whose registration leads to its .git by another spelling, as git holds it live there', () => {
    const dir = lane(27);
    const head = git(dir, 'rev-parse', 'HEAD');
    const backlink = join(adminOf(27), 'gitdir');
    mkdirSync(join(dir, 'sub'));
    const forms: [string, string][] = [
      ['as git wrote it', `${dir}/.git\n`],
      ['a carriage return', `${dir}/.git\r\n`],
      ['a doubled separator', `${dir}//.git\n`],
      ['a step in place', `${dir}/./.git\n`],
      ['down a real directory and back', `${dir}/sub/../.git\n`],
      ['relative to the admin directory', `${relative(adminOf(27), join(dir, '.git'))}\n`],
    ];
    for (const [index, [what, text]] of forms.entries()) {
      writeFileSync(backlink, text);
      expect([what, liveInGit(dir, 27)]).toEqual([what, true]);

      expect([what, laneBinding(repo, dir)]).toEqual([
        what,
        { worktree: dir, gitDir: adminOf(27), commonDir: join(repo, '.git') },
      ]);
      expect(dirtyPaths(ctx(), dir)).toEqual([]);
      sh(ctx(), ['git', 'update-ref', `refs/loop/bound-27-${index}`, head], dir);
      expect(git(repo, 'rev-parse', `refs/loop/bound-27-${index}`)).toBe(head);
    }
  });

  it('binds a lane whose registration names its .git relative to the admin directory', () => {
    const dir = lane(19);
    const named = relative(adminOf(19), join(dir, '.git'));
    expect(named).toStartWith('../');
    writeFileSync(join(adminOf(19), 'gitdir'), `${named}\n`);
    expect(laneBinding(repo, dir)).toEqual({
      worktree: dir,
      gitDir: adminOf(19),
      commonDir: join(repo, '.git'),
    });
    expect(dirtyPaths(ctx(), dir)).toEqual([]);
    // The same rule for a relative backlink: its last part must be the lane's `.git`.
    writeFileSync(join(adminOf(19), 'gitdir'), `${relative(adminOf(19), join(dir, 'other'))}\n`);
    expect(() => sh(ctx(), ['git', 'status', '--porcelain'], dir)).toThrow(/will not run git in/);
  });

  it('says why it would refuse a directory, without throwing and without running git there', () => {
    const dir = lane(25);
    const spawned = spyOn(Bun, 'spawnSync');
    try {
      expect(laneRefusal(repo, repo)).toBeNull();
      expect(laneRefusal(repo, dir)).toBeNull();
      writeFileSync(join(dir, '.git'), `gitdir: ${join(repo, '.git')}\n`);
      expect(laneRefusal(repo, dir)).toBe(
        `its .git points at ${join(repo, '.git')}, not at its registration ${adminOf(25)}`,
      );
      // A file where the lane stood has no `.git` to read: refused, not an error.
      rmSync(dir, { recursive: true, force: true });
      writeFileSync(dir, 'not a directory\n');
      expect(laneRefusal(repo, dir)).toBe(
        `its .git is not a file naming a git directory, not at its registration ${adminOf(25)}`,
      );
      expect(spawned.mock.calls.filter(([, options]) => options?.cwd === dir)).toEqual([]);
    } finally {
      spawned.mockRestore();
      rmSync(dir, { force: true });
    }
  });

  it('knows the main checkout through a link, whichever side names it that way', () => {
    const link = join(scratch, 'repo-link');
    symlinkSync(repo, link);
    expect(laneBinding(repo, link)).toBeNull();
    expect(laneBinding(link, repo)).toBeNull();
    expect(sh(ctx(), ['git', 'rev-parse', '--show-toplevel'], link)).toBe(repo);
    // A lane is bound to the same three paths when the main checkout is named through the link.
    const dir = lane(15);
    expect(laneBinding(link, dir)).toEqual({
      worktree: dir,
      gitDir: adminOf(15),
      commonDir: join(repo, '.git'),
    });
  });

  it('holds the common directory in canonical form, however git spells it', () => {
    // Git 2.53.0 answers `--path-format=absolute` with every link resolved, so no real checkout
    // shows this: git's answer is replaced here by one spelled through a link.
    const link = join(scratch, 'repo-spelled');
    symlinkSync(repo, link);
    const dir = lane(16);
    const real = Bun.spawnSync;
    const spawned = spyOn(Bun, 'spawnSync').mockImplementation(((
      argv: string[],
      options: object,
    ) =>
      argv.includes('--git-common-dir')
        ? { exitCode: 0, stdout: Buffer.from(`${join(link, '.git')}\n`), stderr: Buffer.from('') }
        : real(argv, options)) as typeof Bun.spawnSync);
    try {
      expect(laneBinding(link, dir)).toEqual({
        worktree: dir,
        gitDir: adminOf(16),
        commonDir: join(repo, '.git'),
      });
    } finally {
      spawned.mockRestore();
    }
  });

  it("carries the process's own environment into a bound command", () => {
    const dir = lane(17);
    const before = { name: process.env.GIT_AUTHOR_NAME, email: process.env.GIT_AUTHOR_EMAIL };
    process.env.GIT_AUTHOR_NAME = 'An Identity The Driver Was Given';
    process.env.GIT_AUTHOR_EMAIL = 'given@driver.example';
    try {
      expect(laneGitEnv(repo, dir)).toMatchObject({
        PATH: process.env.PATH,
        GIT_AUTHOR_NAME: 'An Identity The Driver Was Given',
      });
      // What the driver's own environment tells git reaches git in a lane too.
      expect(sh(ctx(), ['git', 'var', 'GIT_AUTHOR_IDENT'], dir)).toStartWith(
        'An Identity The Driver Was Given <given@driver.example> ',
      );
    } finally {
      for (const [key, value] of [
        ['GIT_AUTHOR_NAME', before.name],
        ['GIT_AUTHOR_EMAIL', before.email],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('a lane whose .git pointer was replaced', () => {
  it('is refused before git runs, and a binding taken beforehand reaches only the registered repository', () => {
    const dir = lane(20);
    writeFileSync(join(dir, 'untracked.txt'), 'the lane as the driver left it\n');
    const before = laneGitEnv(repo, dir) as Record<string, string | undefined>;
    const head = git(dir, 'rev-parse', 'HEAD');
    const other = forged('forged-pointer');
    const foreignRefs = other.refs();
    writeFileSync(join(dir, '.git'), `gitdir: ${other.gitDir}\n`);

    // The control: git left to find the repository itself runs the seat's command.
    git(dir, 'status', '--porcelain');
    expect(existsSync(other.marker)).toBe(true);
    rmSync(other.marker);

    // The driver's status and a driver write are both refused, and nothing of the seat's ran.
    expect(() => dirtyPaths(ctx(), dir)).toThrow(/its \.git points at .*forged-pointer/);
    expect(() => sh(ctx(), ['git', 'update-ref', 'refs/loop/probe-20', head], dir)).toThrow(
      /will not run git in/,
    );
    expect(existsSync(other.marker)).toBe(false);
    expect(other.refs()).toBe(foreignRefs);
    expect(() => git(repo, 'rev-parse', '--verify', '--quiet', 'refs/loop/probe-20')).toThrow();

    // A binding read before the swap still names the registered repository alone: the status is the
    // real lane's, the write lands in the real repository, and the forged one is neither read nor run.
    expect(bound(dir, before, 'status', '--porcelain')).toEqual({
      exit: 0,
      out: '?? untracked.txt',
    });
    expect(bound(dir, before, 'update-ref', 'refs/loop/bound-20', head).exit).toBe(0);
    expect(git(repo, 'rev-parse', 'refs/loop/bound-20')).toBe(head);
    expect(existsSync(other.marker)).toBe(false);
    expect(other.refs()).toBe(foreignRefs);
  });

  it('is refused when the pointer is gone or is a directory', () => {
    const dir = lane(21);
    rmSync(join(dir, '.git'));
    expect(() => laneBinding(repo, dir)).toThrow(/its \.git is not a file naming a git directory/);
    git(dir, 'init', '-q');
    expect(() => laneBinding(repo, dir)).toThrow(/its \.git is not a file naming a git directory/);
  });

  it('is refused when the pointer is a link, even to a file that names the registration', () => {
    const dir = lane(22);
    const elsewhere = join(scratch, 'pointer-22');
    writeFileSync(elsewhere, `gitdir: ${adminOf(22)}\n`);
    rmSync(join(dir, '.git'));
    symlinkSync(elsewhere, join(dir, '.git'));
    expect(() => laneBinding(repo, dir)).toThrow(/its \.git is not a file naming a git directory/);
  });

  it('is refused when the pointer does not begin with gitdir:', () => {
    const dir = lane(23);
    // A first word as long as the one git writes: only the word itself tells the two apart.
    writeFileSync(join(dir, '.git'), `gitfile ${adminOf(23)}\n`);
    expect(() => laneBinding(repo, dir)).toThrow(/its \.git is not a file naming a git directory/);
  });

  it('is refused when the pointer has a second line', () => {
    const dir = lane(24);
    // Two lines that, read as one path, fold back onto the registration: only the one-line rule
    // refuses them.
    writeFileSync(join(dir, '.git'), `gitdir: ${adminOf(24)}/x\n/..\n`);
    expect(() => laneBinding(repo, dir)).toThrow(/its \.git is not a file naming a git directory/);
  });
});

describe('a lane whose commondir was redirected', () => {
  it("is refused before git runs, and a binding taken beforehand still keeps git off the seat's configuration", () => {
    const dir = lane(30);
    writeFileSync(join(dir, 'untracked.txt'), 'the lane as the driver left it\n');
    const before = laneGitEnv(repo, dir) as Record<string, string | undefined>;
    const head = git(dir, 'rev-parse', 'HEAD');
    const other = forged('forged-common');
    const foreignRefs = other.refs();
    writeFileSync(join(adminOf(30), 'commondir'), `${other.gitDir}\n`);

    // The control: the lane's own `.git` is untouched, and git still runs the seat's command.
    git(dir, 'status', '--porcelain');
    expect(existsSync(other.marker)).toBe(true);
    rmSync(other.marker);

    expect(() => dirtyPaths(ctx(), dir)).toThrow(
      /its registration's commondir leads to .*forged-common/,
    );
    expect(() => sh(ctx(), ['git', 'update-ref', 'refs/loop/probe-30', head], dir)).toThrow(
      /will not run git in/,
    );
    expect(existsSync(other.marker)).toBe(false);
    expect(other.refs()).toBe(foreignRefs);

    expect(() => git(repo, 'rev-parse', '--verify', '--quiet', 'refs/loop/probe-30')).toThrow();

    // A binding read before the redirect still keeps git on this repository's configuration: the
    // status is the real lane's and the seat's command does not run. Refs are another matter (git's
    // ref store reads `commondir` itself), which is why the refusal above is read before each command.
    expect(bound(dir, before, 'status', '--porcelain')).toEqual({
      exit: 0,
      out: '?? untracked.txt',
    });
    expect(existsSync(other.marker)).toBe(false);
    expect(other.refs()).toBe(foreignRefs);

    // Put back, the lane is the registered one again and the write lands in this repository.
    writeFileSync(join(adminOf(30), 'commondir'), '../..\n');
    sh(ctx(), ['git', 'update-ref', 'refs/loop/bound-30', head], dir);
    expect(git(repo, 'rev-parse', 'refs/loop/bound-30')).toBe(head);
    expect(other.refs()).toBe(foreignRefs);
  });

  it('is refused when the commondir file is gone', () => {
    const dir = lane(31);
    rmSync(join(adminOf(31), 'commondir'));
    expect(() => laneBinding(repo, dir)).toThrow(/commondir leads to nothing readable/);
  });
});

describe('the shell every stage runs git through', () => {
  it('hands git the three paths in a lane, and nothing of its own in the main checkout', () => {
    const c = ctx();
    const dir = lane(35);
    const spawned = spyOn(Bun, 'spawnSync');
    try {
      sh(c, ['git', 'status', '--porcelain'], dir);
      sh(c, ['git', 'status', '--porcelain']);
      const [inLane, inMain] = spawned.mock.calls
        .filter(([argv]) => Array.isArray(argv) && argv[1] === 'status')
        .map(([, options]) => options as { cwd: string; env?: Record<string, string> });
      expect(inLane.cwd).toBe(dir);
      expect(inLane.env).toMatchObject({
        GIT_DIR: adminOf(35),
        GIT_COMMON_DIR: join(repo, '.git'),
        GIT_WORK_TREE: dir,
      });
      expect(inMain.cwd).toBe(repo);
      expect(inMain.env).toBeUndefined();
    } finally {
      spawned.mockRestore();
    }
  });
});

describe('a lane as the driver ordinarily uses it', () => {
  it('reads status and the head, is reused, pushes to the remote, and is removed', () => {
    const c = ctx();
    const dir = lane(40);
    expect(dirtyPaths(c, dir)).toEqual([]);
    expect(sh(c, ['git', 'rev-parse', 'HEAD'], dir)).toBe(git(repo, 'rev-parse', 'origin/main'));
    expect(worktreeFor(c, 40)).toBe(dir);

    git(dir, 'switch', '-q', '-c', 'fix/bound-40');
    writeFileSync(join(dir, 'work.txt'), 'a finished change\n');
    expect(dirtyPaths(c, dir)).toEqual(['?? work.txt']);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: the change for 40');
    const head = sh(c, ['git', 'rev-parse', 'HEAD'], dir);
    expect(sh(c, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], dir)).toBe('fix/bound-40');
    sh(c, ['git', 'push', 'origin', 'HEAD:refs/heads/fix/bound-40'], dir);
    expect(git(join(scratch, 'origin.git'), 'rev-parse', 'refs/heads/fix/bound-40')).toBe(head);

    expect(removeLane(c, 40, dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('git spawned without the shell, across the skills', () => {
  const skills = join(import.meta.dir, '..', '..');
  const sources = [...new Bun.Glob('**/*.ts').scanSync({ cwd: skills })]
    .filter((path) => !path.endsWith('.test.ts') && !path.includes('node_modules'))
    .sort()
    .map((path) => ({ path, text: flat(readFileSync(join(skills, path), 'utf8')) }));

  it('is spawned only where this list says, each in a directory the list names', () => {
    // A git process that does not go through `sh` is not bound by it. One added in a lane must ask
    // for the binding itself (`laneGitEnv`) and be listed here; `references/pipeline.md` ('Git in a
    // lane') names the ones that run in a lane.
    const direct = Object.fromEntries(
      sources.flatMap(({ path, text }) => {
        const count = text.match(/\bBun\.spawn(Sync)?\(\['git',/g)?.length ?? 0;
        return count ? [[path, count]] : [];
      }),
    );
    expect(direct).toEqual({
      // The main checkout, or a directory that is no lane.
      'burn-down-github-issues/lib/floor/probe.ts': 1,
      'fix-github-issue/lib/config.ts': 2,
      'fix-github-issue/lib/follow-base.ts': 1,
      'fix-github-issue/lib/lane-git.ts': 1,
      'fix-github-issue/lib/panel.ts': 1,
      'fix-github-issue/lib/skill-commit.ts': 1,
      // A lane, bound: the `ls-remote` after a coder's turn and after a prover's.
      'code-github-issue/lib/code.ts': 1,
      'prove-github-issue/lib/prove.ts': 1,
      // A lane, bound: `merge-base --is-ancestor` in `placeWork`, `diff` and `patch-id` in `netChangeId`.
      'fix-github-issue/lib/pipeline.ts': 3,
      // `probeGit` and `checkoutAt`, each in the main checkout only (below).
      'fix-github-issue/lib/lane.ts': 2,
    });
  });

  it('asks for the binding at every one that runs in a lane', () => {
    const asking = (path: string) =>
      sources
        .find((source) => source.path === path)
        ?.text.match(/\blaneGitEnv\(ctx\.repoRoot, cwd\)/g)?.length ?? 0;
    expect(asking('code-github-issue/lib/code.ts')).toBe(1);
    expect(asking('prove-github-issue/lib/prove.ts')).toBe(1);
    // One for `placeWork`, one shared by the two processes of `netChangeId`.
    expect(asking('fix-github-issue/lib/pipeline.ts')).toBe(2);
  });

  it('runs probeGit, which binds nothing, in the main checkout alone', () => {
    const calls = sources.flatMap(({ text }) => text.match(/\bprobeGit\([^,)]*/g) ?? []);
    expect([...new Set(calls)].sort()).toEqual(['probeGit(ctx.repoRoot', 'probeGit(cwd: string']);
  });

  it('runs checkoutAt, which leaves git to find the repository, in the main checkout alone', () => {
    const calls = sources.flatMap(({ text }) => text.match(/\bcheckoutAt\([^,)]*/g) ?? []);
    expect([...new Set(calls)].sort()).toEqual([
      'checkoutAt(ctx.repoRoot',
      'checkoutAt(dir: string',
    ]);
  });
});
