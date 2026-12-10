import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SNAP = join(import.meta.dir, 'snap.sh');

function run(cwd: string, cmd: string[]): string {
  const result = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(' ')}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

const git = (cwd: string, ...args: string[]) => run(cwd, ['git', ...args]);
const snap = (cwd: string, ...args: string[]) => run(cwd, ['sh', SNAP, ...args]);

/** One commit, then a staged edit, an unstaged edit on top, an untracked file, and an ignored one. */
function dirtyRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'unslop-snap-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'dev@example.invalid');
  git(root, 'config', 'user.name', 'Dev');
  writeFileSync(join(root, 'tracked.txt'), 'one\n');
  writeFileSync(join(root, '.gitignore'), 'ignored.log\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  writeFileSync(join(root, 'tracked.txt'), 'one\ntwo\n');
  git(root, 'add', 'tracked.txt');
  writeFileSync(join(root, 'tracked.txt'), 'one\ntwo\nthree\n');
  writeFileSync(join(root, 'untracked.txt'), 'new\n');
  writeFileSync(join(root, 'ignored.log'), 'noise\n');
  return root;
}

describe('snap.sh', () => {
  it('records tracked, staged, and untracked work, and nothing ignored', () => {
    const root = dirtyRepo();
    const sha = snap(root, 'before');
    expect(git(root, 'rev-parse', 'refs/unslop/before')).toBe(sha);
    expect(git(root, 'ls-tree', '-r', '--name-only', sha).split('\n')).toEqual([
      '.gitignore',
      'tracked.txt',
      'untracked.txt',
    ]);
    expect(git(root, 'show', `${sha}:tracked.txt`)).toBe('one\ntwo\nthree');
  });

  it('leaves the index, the working tree, and HEAD as it found them', () => {
    const root = dirtyRepo();
    const status = git(root, 'status', '--short');
    const staged = git(root, 'show', ':tracked.txt');
    const head = git(root, 'rev-parse', 'HEAD');
    snap(root, 'before');
    expect(git(root, 'status', '--short')).toBe(status);
    expect(git(root, 'show', ':tracked.txt')).toBe(staged);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(readdirSync(join(root, '.git')).filter((name) => name.startsWith('unslop-index'))).toEqual([]);
  });

  it('restores a refused cut from the rolling snapshot, and undoes a whole pass', () => {
    const root = dirtyRepo();
    snap(root, 'before');
    snap(root, 'kept');
    writeFileSync(join(root, 'tracked.txt'), 'one\nthree\n');
    snap(root, 'kept');
    rmSync(join(root, 'untracked.txt'));
    writeFileSync(join(root, 'tracked.txt'), 'one\n');
    git(root, 'restore', '--source=refs/unslop/kept', '--worktree', '--', 'tracked.txt', 'untracked.txt');
    expect(git(root, 'show', 'refs/unslop/kept:tracked.txt')).toBe('one\nthree');
    expect(existsSync(join(root, 'untracked.txt'))).toBe(true);
    expect(git(root, 'diff', '--stat', 'refs/unslop/before', 'refs/unslop/kept')).toContain('tracked.txt');
    git(root, 'restore', '--source=refs/unslop/before', '--worktree', '--', ':/');
    // Snapshot against snapshot: a working-tree diff would report the untracked file as deleted.
    snap(root, 'undone');
    expect(git(root, 'diff', '--stat', 'refs/unslop/before', 'refs/unslop/undone')).toBe('');
  });

  it('refuses to replace a before, and takes a prefixed name for a second pass', () => {
    const root = dirtyRepo();
    const first = snap(root, 'before');
    const again = Bun.spawnSync(['sh', SNAP, 'before'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    expect(again.exitCode).toBe(1);
    expect(git(root, 'rev-parse', 'refs/unslop/before')).toBe(first);
    const second = snap(root, 'p2/before');
    expect(git(root, 'rev-parse', 'refs/unslop/p2/before')).toBe(second);
  });

  it('chains each kept step onto the last, and keeps the commit when nothing changed', () => {
    const root = dirtyRepo();
    const first = snap(root, 'kept');
    expect(snap(root, 'kept')).toBe(first);
    writeFileSync(join(root, 'tracked.txt'), 'one\n');
    const second = snap(root, 'kept', 'remove two and three');
    expect(git(root, 'rev-parse', `${second}^`)).toBe(first);
    expect(git(root, 'log', '--format=%s', '-1', second)).toBe('remove two and three');
    expect(git(root, 'rev-parse', `${first}^`)).toBe(git(root, 'rev-parse', 'HEAD'));
  });

  it('refuses to run without a name', () => {
    const root = dirtyRepo();
    const result = Bun.spawnSync(['sh', SNAP], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode).not.toBe(0);
  });
});
