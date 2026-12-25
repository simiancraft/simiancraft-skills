/**
 * Probes of the limits the change states, and one it does not, for pull request 304 (issue 296).
 * Head only: it imports `laneGitEnv` from the checkout named on the command line.
 *
 *   bun 00304-2026-12-25-stated-limits.ts <checkout>
 *
 *   1. a binding read from the registration, then `commondir` redirected: where a ref write lands
 *   2. a gitlink in the lane's index over a nested repository whose configuration names a command
 *   3. `<registration>/config.worktree` naming a command, with `extensions.worktreeConfig` on
 *   4. the cost of reading the binding with 200 registered worktrees
 * Each other repository's command appends its own name to a marker file when git runs it.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CHECKOUT = process.argv[2];
if (!CHECKOUT) throw new Error('usage: bun 00304-2026-12-25-stated-limits.ts <checkout>');
const lib = (file: string) => import(join(CHECKOUT, 'skills', 'fix-github-issue', 'lib', file));
const { dirtyPaths, worktreeFor } = await lib('lane.ts');
const { laneBinding, laneGitEnv } = await lib('lane-git.ts');

mkdirSync('/tmp/proof-296', { recursive: true });
const W = realpathSync(mkdtempSync('/tmp/proof-296/limits-'));
const show = (text: string) => text.replaceAll(W, '<W>').replace(/\b[0-9a-f]{40}\b/g, '<commit>');
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};
const repo = join(W, 'repo');
git(W, 'init', '-q', '--bare', '-b', 'main', join(W, 'origin.git'));
git(W, 'clone', '-q', join(W, 'origin.git'), repo);
writeFileSync(join(repo, 'a.txt'), 'one\n');
git(repo, 'add', '.');
git(repo, 'commit', '-q', '-m', 'one');
git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
const ctx = {
  project: { remote: 'origin', baseBranch: 'main', worktreeRoot: 'wt' },
  repoRoot: repo,
  runId: 'this-run',
  dryRun: false,
  log: () => {},
};
const marker = join(W, 'ran');
const command = (key: string) => {
  const file = join(W, `cmd-${key.replaceAll(" ", "-")}`); // git runs these through a shell: no spaces
  writeFileSync(file, `#!/bin/sh\necho '${key}' >> '${marker}'\n`);
  chmodSync(file, 0o755);
  return file;
};
const ran = () => {
  const out = existsSync(marker)
    ? [...new Set(readFileSync(marker, 'utf8').trim().split('\n'))].sort().join(', ')
    : '(none)';
  if (existsSync(marker)) rmSync(marker);
  return out;
};
const attempt = (call: () => unknown) => {
  try {
    return `returned ${JSON.stringify(call())}`;
  } catch (error) {
    return `THREW ${String((error as Error).message).split('\n').join(' | ')}`;
  }
};
const bound = (dir: string, env: Record<string, string | undefined>, ...args: string[]) => {
  const run = Bun.spawnSync(['git', ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
  return `exit ${run.exitCode}, printed ${JSON.stringify(run.stdout.toString().trim())}`;
};

console.log(`checkout commit: ${git(CHECKOUT, 'rev-parse', 'HEAD')}`);
console.log(`git: ${git(CHECKOUT, '--version')}; bun: ${Bun.version}`);

{
  console.log('\n==== 1. a binding read first, then commondir redirected (the check is not held across the command)');
  const dir = worktreeFor(ctx, 30);
  const env = laneGitEnv(repo, dir) as Record<string, string | undefined>;
  const other = join(W, 'other-1');
  git(W, 'clone', '-q', repo, other);
  git(other, 'config', 'core.fsmonitor', command('other-1 core.fsmonitor'));
  const theirs = git(other, 'for-each-ref', '--format=%(refname)');
  const ours = git(repo, 'for-each-ref', '--format=%(refname)');
  writeFileSync(join(repo, '.git', 'worktrees', 'issue-30', 'commondir'), `${join(other, '.git')}\n`);
  console.log(`  git rev-parse --git-common-dir under that binding: ${show(bound(dir, env, 'rev-parse', '--git-common-dir'))}`);
  console.log(`  git status --porcelain under that binding: ${show(bound(dir, env, 'status', '--porcelain'))}; commands that ran: ${ran()}`);
  console.log(`  git update-ref refs/loop/probe HEAD under that binding: ${show(bound(dir, env, 'update-ref', 'refs/loop/probe', 'HEAD'))}`);
  const added = (before: string, after: string) =>
    after.split('\n').filter((ref) => ref && !before.split('\n').includes(ref)).join(', ') || '(none)';
  console.log(`  refs added: this repository ${added(ours, git(repo, 'for-each-ref', '--format=%(refname)'))}; the other repository ${added(theirs, git(other, 'for-each-ref', '--format=%(refname)'))}`);
  console.log(`  a binding read now: ${show(attempt(() => laneBinding(repo, dir)))}`);
  writeFileSync(join(repo, '.git', 'worktrees', 'issue-30', 'commondir'), '../..\n');
}

{
  console.log('\n==== 2. a gitlink in the index over a nested repository whose configuration names a command');
  const dir = worktreeFor(ctx, 31);
  const nested = join(dir, 'nested');
  git(W, 'clone', '-q', repo, nested);
  git(nested, 'config', 'core.fsmonitor', command('nested core.fsmonitor'));
  git(dir, 'add', 'nested');
  ran();
  console.log(`  a binding read now: ${show(attempt(() => laneBinding(repo, dir)))}`);
  console.log(`  dirtyPaths(lane): ${show(attempt(() => dirtyPaths(ctx, dir)))}; commands that ran: ${ran()}`);
}

{
  console.log('\n==== 3. <registration>/config.worktree naming a command');
  const dir = worktreeFor(ctx, 32);
  const admin = join(repo, '.git', 'worktrees', 'issue-32');
  writeFileSync(join(admin, 'config.worktree'), `[core]\n\tfsmonitor = ${command('config.worktree core.fsmonitor')}\n`);
  console.log(`  extensions.worktreeConfig unset in the repository: a binding read now: ${show(attempt(() => laneBinding(repo, dir)))}`);
  console.log(`    dirtyPaths(lane): ${show(attempt(() => dirtyPaths(ctx, dir)))}; commands that ran: ${ran()}`);
  git(repo, 'config', 'extensions.worktreeConfig', 'true');
  console.log(`  extensions.worktreeConfig true in the repository (git sparse-checkout sets it): dirtyPaths(lane): ${show(attempt(() => dirtyPaths(ctx, dir)))}; commands that ran: ${ran()}`);
  git(repo, 'config', '--unset', 'extensions.worktreeConfig');
  rmSync(join(admin, 'config.worktree'));
}

{
  console.log('\n==== 4. the cost of reading the binding');
  const dir = worktreeFor(ctx, 33);
  const time = (label: string) => {
    const start = Bun.nanoseconds();
    for (let i = 0; i < 200; i++) laneBinding(repo, dir);
    console.log(`  ${label}: ${((Bun.nanoseconds() - start) / 200 / 1e6).toFixed(2)} ms a read (mean of 200)`);
  };
  console.log(`  registered worktrees: ${git(repo, 'worktree', 'list').split('\n').length - 1}`);
  time('as it is');
  mkdirSync(join(repo, 'many'));
  for (let i = 0; i < 200; i++) git(repo, 'worktree', 'add', '-q', '--detach', join(repo, 'many', `w${i}`), 'HEAD');
  console.log(`  registered worktrees: ${git(repo, 'worktree', 'list').split('\n').length - 1}`);
  time('with 200 more');
  const start = Bun.nanoseconds();
  for (let i = 0; i < 20; i++) Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: dir, stdout: 'pipe' });
  console.log(`  for scale, one git rev-parse HEAD process: ${((Bun.nanoseconds() - start) / 20 / 1e6).toFixed(2)} ms (mean of 20)`);
}
