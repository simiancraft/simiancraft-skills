import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectConfig } from './config.ts';
import { createContext } from './context.ts';
import { readSkillCommit } from './skill-commit.ts';

let scratch: string;
let repo: string;
let skill: string;
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

/**
 * Ask from a process of its own: Bun.spawnSync hands git the environment its process started with,
 * so a variable assigned here at run time would never reach the helper's git. The fixtures stay in
 * this worktree; the ceiling keeps discovery from climbing into the repository around them.
 */
const fresh = (directory: string, env: Record<string, string>) => {
  const run = Bun.spawnSync(
    [
      process.execPath,
      '--eval',
      `import { readSkillCommit } from ${JSON.stringify(join(import.meta.dir, 'skill-commit.ts'))}; console.log(JSON.stringify({ record: readSkillCommit(process.cwd()), gitDir: process.env.GIT_DIR }));`,
    ],
    {
      cwd: directory,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: scratch, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  if (run.exitCode !== 0) throw new Error(`fresh process: ${run.stderr.toString()}`);
  return JSON.parse(run.stdout.toString()) as { record: unknown; gitDir?: string };
};

beforeAll(() => {
  scratch = mkdtempSync(join(process.cwd(), '.skill-commit-'));
  repo = join(scratch, 'repo');
  git(scratch, 'init', '-q', '-b', 'main', repo);
  skill = join(repo, 'skills', 'example');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), 'tracked skill\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'initial');
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the skill commit at run start', () => {
  it('answers the checkout top level and full HEAD for a tracked directory', () => {
    expect(readSkillCommit(skill)).toEqual({ root: repo, commit: git(repo, 'rev-parse', 'HEAD') });
  });

  it('does not attribute an untracked copy to its surrounding repository', () => {
    const copy = join(repo, 'plugin-copy');
    mkdirSync(copy);
    writeFileSync(join(copy, 'SKILL.md'), 'untracked copy\n');
    expect(readSkillCommit(copy)).toBeNull();
  });

  it('answers null outside git', () => {
    const outside = join(scratch, 'outside');
    mkdirSync(outside);
    expect(fresh(outside, {}).record).toBeNull();
  });

  it('follows the directory, not a repository named in the inherited environment', () => {
    const other = join(scratch, 'other');
    git(scratch, 'init', '-q', '-b', 'main', other);
    writeFileSync(join(other, 'SKILL.md'), 'another repository\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'other');
    const outside = join(scratch, 'outside-with-overrides');
    mkdirSync(outside);
    const gitDir = join(other, '.git');
    const overrides = {
      GIT_DIR: gitDir,
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: join(gitDir, 'index'),
    };

    expect(fresh(outside, { GIT_DIR: gitDir })).toEqual({ record: null, gitDir });
    expect(fresh(outside, overrides)).toEqual({ record: null, gitDir });
    const tracked = { root: repo, commit: git(repo, 'rev-parse', 'HEAD') };
    expect(tracked.commit).not.toBe(git(other, 'rev-parse', 'HEAD'));
    expect(fresh(skill, { GIT_DIR: gitDir })).toEqual({ record: tracked, gitDir });
    expect(fresh(skill, overrides)).toEqual({ record: tracked, gitDir });
  });

  it('answers null when tracked files have no readable HEAD', () => {
    const unborn = join(scratch, 'unborn');
    git(scratch, 'init', '-q', '-b', 'main', unborn);
    writeFileSync(join(unborn, 'SKILL.md'), 'staged only\n');
    git(unborn, 'add', '.');
    expect(readSkillCommit(unborn)).toBeNull();
  });

  it('preserves the option through createContext and the floor spread copy', () => {
    const options: Parameters<typeof createContext>[0] = {
      project: { worktreeRoot: 'wt' } as ProjectConfig,
      knobs: {
        autoMerge: 'never' as const,
        maxReviewRounds: 3,
        checksTimeoutMinutes: 1,
        smokeTimeoutMinutes: 1,
      },
      seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
      repoRoot: repo,
      invokeRoot: repo,
      promptsDirs: [skill],
      dryRun: true,
      botLogin: 'test',
    };
    const record = readSkillCommit(skill);
    expect(record).not.toBeNull();
    const ctx = createContext({ ...options, skillCommit: record });
    expect(ctx.skillCommit).toEqual(record);
    expect({ ...ctx, integrationQueue: Promise.resolve() }.skillCommit).toEqual(record);
    expect(createContext({ ...options, skillCommit: null }).skillCommit).toBeNull();
    expect(createContext(options).skillCommit).toBeUndefined();
  });
});
