// Calls the checkout's own readSkillCommit over real directories and prints each answer, with the
// git commands the helper started for it.
//
//   bun 00123-2026-12-25-helper-probe.ts          (from the root of a checkout that has the helper)
//
// A recording `git` must be first on PATH and GIT_CALL_LOG must name its log file: the stand-in
// appends one line per call and then runs /usr/bin/git. The probe's own bookkeeping calls
// /usr/bin/git directly, so the log holds only the helper's calls. Paths are printed by name.
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const checkout = process.cwd();
const { readSkillCommit } = await import(join(checkout, 'skills/fix-github-issue/lib/skill-commit.ts'));
const log = process.env.GIT_CALL_LOG as string;
const real = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['/usr/bin/git', '-c', 'user.name=p', '-c', 'user.email=p@p', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

const scratch = mkdtempSync(join(tmpdir(), 'helper-probe-'));
const repo = join(scratch, 'repo');
real(scratch, 'init', '-q', '-b', 'main', repo);
mkdirSync(join(repo, 'skills/example'), { recursive: true });
writeFileSync(join(repo, 'skills/example/SKILL.md'), 'tracked\n');
writeFileSync(join(repo, '.gitignore'), 'ignored/\n');
real(repo, 'add', '.');
real(repo, 'commit', '-q', '-m', 'one');
const repoHead = real(repo, 'rev-parse', 'HEAD');
mkdirSync(join(repo, 'plugin-copy'));
writeFileSync(join(repo, 'plugin-copy/SKILL.md'), 'untracked\n');
mkdirSync(join(repo, 'ignored'));
writeFileSync(join(repo, 'ignored/SKILL.md'), 'ignored\n');
mkdirSync(join(repo, 'empty'));
mkdirSync(join(repo, 'skills/mixed'));
writeFileSync(join(repo, 'skills/mixed/a.md'), 'tracked\n');
real(repo, 'add', 'skills/mixed/a.md');
real(repo, 'commit', '-q', '-m', 'two');
const repoHead2 = real(repo, 'rev-parse', 'HEAD');
writeFileSync(join(repo, 'skills/mixed/b.md'), 'untracked beside a tracked file\n');
const outside = join(scratch, 'outside');
mkdirSync(outside);
const unborn = join(scratch, 'unborn');
real(scratch, 'init', '-q', '-b', 'main', unborn);
writeFileSync(join(unborn, 'SKILL.md'), 'staged only\n');
real(unborn, 'add', '.');
symlinkSync(join(repo, 'skills/example'), join(scratch, 'link-to-example'));
const linked = join(scratch, 'second-worktree');
real(repo, 'worktree', 'add', '-q', '--detach', linked, repoHead);

const names: [string, string][] = [
  [linked, '<second worktree>'],
  [repo, '<repo>'],
  [scratch, '<scratch>'],
  [checkout, '<checkout>'],
];
const mask = (text: string) => names.reduce((t, [path, name]) => t.split(path).join(name), text);
const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);

let n = 0;
function row(label: string, directory: string, expected: string, env: Record<string, string> = {}) {
  writeFileSync(log, '');
  let answer: unknown;
  if (Object.keys(env).length > 0) {
    // Bun.spawnSync inherits the environment the process started with, so a changed environment
    // needs a child process.
    const run = Bun.spawnSync(
      [
        process.execPath,
        '--eval',
        `const { readSkillCommit } = await import(${JSON.stringify(join(checkout, 'skills/fix-github-issue/lib/skill-commit.ts'))}); console.log(JSON.stringify(readSkillCommit(${JSON.stringify(directory)})));`,
      ],
      { cwd: checkout, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' },
    );
    answer = JSON.parse(run.stdout.toString().trim() || '"<no output>"');
  } else {
    answer = readSkillCommit(directory);
  }
  n += 1;
  const got = mask(JSON.stringify(answer));
  const made = calls();
  console.log(`case ${String(n).padStart(2, '0')}: ${label}`);
  console.log(`  directory: ${mask(directory)}`);
  for (const [key, value] of Object.entries(env)) console.log(`  environment: ${key}=${mask(value)}`);
  console.log(`  answered:  ${got}`);
  console.log(`  expected:  ${mask(expected)}  ${got === mask(expected) ? 'SAME' : 'DIFFERENT'}`);
  console.log(`  git calls: ${made.length}${made.map((c) => `\n    git ${mask(c)}`).join('')}`);
}

const record = (root: string, commit: string) => JSON.stringify({ root, commit });
const checkoutHead = real(checkout, 'rev-parse', 'HEAD');
console.log(`checkout HEAD ${checkoutHead}; scratch repository commits ${repoHead} then ${repoHead2}`);
row('the checkout\'s own driver directory (this checkout is a linked worktree)', join(checkout, 'skills/burn-down-github-issues'), record(checkout, checkoutHead));
row('a tracked directory', join(repo, 'skills/example'), record(repo, repoHead2));
row('the same directory with a trailing slash', `${join(repo, 'skills/example')}/`, record(repo, repoHead2));
row('a symbolic link to a tracked directory', join(scratch, 'link-to-example'), record(repo, repoHead2));
row('a tracked directory in a second worktree of that repository, at the earlier commit', join(linked, 'skills/example'), record(linked, repoHead));
row('an untracked directory inside a repository', join(repo, 'plugin-copy'), 'null');
row('a directory the repository ignores', join(repo, 'ignored'), 'null');
row('an empty directory inside a repository', join(repo, 'empty'), 'null');
row('a directory outside git', outside, 'null');
row('a repository with staged files and no commit', unborn, 'null');
row('a directory that does not exist', join(scratch, 'absent'), 'null');
row('a directory holding one tracked and one untracked file', join(repo, 'skills/mixed'), record(repo, repoHead2));
writeFileSync(join(repo, 'skills/example/SKILL.md'), 'edited and not committed\n');
row('a tracked directory whose file was edited and not committed', join(repo, 'skills/example'), record(repo, repoHead2));
row('a directory outside git, with GIT_DIR naming another repository', outside, 'null', { GIT_DIR: join(repo, '.git') });
row('an untracked directory, with GIT_DIR and GIT_WORK_TREE naming its repository', join(repo, 'plugin-copy'), 'null', { GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo });
console.log(`scratch left at ${mask(scratch)} (a temporary directory)`);
