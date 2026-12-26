// unpopulated-submodule.ts
// Run from a checkout's root: `bun unpopulated-submodule.ts`. Builds, under the system temporary
// directory, a repository with a real submodule (`git submodule add`), and a lane of it made with
// `git worktree add`, which leaves the submodule's directory empty. Two files are then written in
// the lane: one inside that directory, one at the root. The checkout's own `keepUncommittedWork`
// is asked for the lane, and what git says of the lane and what the returned ref holds are printed.
// A second lane holds only the file inside the submodule's directory. Nothing outside the temporary
// directory is written.
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const { keepUncommittedWork } = await import(resolve(root, 'skills/fix-github-issue/lib/lane.ts'));
const tmp = fs.mkdtempSync(join(tmpdir(), 'proof-149-submodule-'));
const N = (s: string) => s.split(tmp).join('<tmp>');
const run = (cwd: string, ...cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(' ')}\n${p.stderr.toString()}`);
  return p.stdout.toString().trimEnd();
};
const attempt = (cwd: string, ...cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  return `exit ${p.exitCode}; stdout ${JSON.stringify(N(p.stdout.toString().trimEnd()))}; stderr ${JSON.stringify(N(p.stderr.toString().trimEnd().split('\n')[0]))}`;
};
const init = (dir: string) => {
  fs.mkdirSync(dir);
  run(dir, 'git', 'init', '-q', '-b', 'main');
  run(dir, 'git', 'config', 'user.name', 't');
  run(dir, 'git', 'config', 'user.email', 't@t');
};

console.log(`# checkout HEAD: ${run(root, 'git', 'rev-parse', 'HEAD')}; lane.ts blob ${run(root, 'git', 'hash-object', 'skills/fix-github-issue/lib/lane.ts')}`);
console.log(`# git ${run(root, 'git', '--version').split(' ')[2]}, bun ${Bun.version}; the temporary directory is printed as <tmp>`);

const library = join(tmp, 'library');
init(library);
fs.writeFileSync(join(library, 'lib.txt'), 'the library\n');
run(library, 'git', 'add', '.');
run(library, 'git', 'commit', '-q', '-m', 'the library');
const repo = join(tmp, 'repo');
init(repo);
fs.writeFileSync(join(repo, 'a.txt'), 'as committed\n');
run(repo, 'git', '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'vendor/lib');
run(repo, 'git', 'add', '.');
run(repo, 'git', 'commit', '-q', '-m', 'a file and a submodule');
const ctx = { project: { repo: 'o/r' }, repoRoot: repo, dryRun: false, log: () => {} };

const scene = (issue: number, title: string, rootNote: boolean) => {
  console.log(`\n## ${title}`);
  const lane = join(tmp, 'wt', `issue-${issue}`);
  run(repo, 'git', 'worktree', 'add', '-q', '--detach', lane, 'main');
  console.log(`the lane after git worktree add: vendor/lib holds ${fs.readdirSync(join(lane, 'vendor/lib')).length} entr(ies); its index entry: ${run(lane, 'git', 'ls-files', '--stage', 'vendor/lib').replace(/[0-9a-f]{40}/, '<commit>')}`);
  fs.writeFileSync(join(lane, 'vendor/lib/patch-notes.txt'), 'written in the directory of the submodule\n');
  if (rootNote) fs.writeFileSync(join(lane, 'notes.txt'), 'untracked at the root\n');
  console.log(`git status --porcelain: ${JSON.stringify(run(lane, 'git', 'status', '--porcelain'))}`);
  console.log(`git status --porcelain --ignored: ${JSON.stringify(run(lane, 'git', 'status', '--porcelain', '--ignored'))}`);
  console.log(`git ls-files --others: ${JSON.stringify(run(lane, 'git', 'ls-files', '--others'))}`);
  console.log(`git check-ignore -v vendor/lib/patch-notes.txt: ${attempt(lane, 'git', 'check-ignore', '-v', 'vendor/lib/patch-notes.txt')}`);
  console.log(`git add --dry-run vendor/lib/patch-notes.txt: ${attempt(lane, 'git', 'add', '--dry-run', 'vendor/lib/patch-notes.txt')}`);
  try {
    const ref = keepUncommittedWork(ctx, issue, lane);
    console.log(`keepUncommittedWork returned ${ref.replace(/[0-9a-f]{12}$/, '<sha>')}`);
    const names = run(repo, 'git', 'ls-tree', '-r', '--name-only', ref).split('\n');
    console.log(`the ref's tree: ${names.join(', ')}`);
    console.log(`vendor/lib/patch-notes.txt is in the ref's tree: ${names.includes('vendor/lib/patch-notes.txt')}; in its second parent's tree: ${run(repo, 'git', 'ls-tree', '-r', '--name-only', `${ref}^2`).split('\n').includes('vendor/lib/patch-notes.txt')}`);
    console.log(`git rev-list --objects <ref> names the file's blob (${run(lane, 'git', 'hash-object', 'vendor/lib/patch-notes.txt').slice(0, 12)}): ${run(repo, 'git', 'rev-list', '--objects', ref).includes(run(lane, 'git', 'hash-object', 'vendor/lib/patch-notes.txt'))}`);
  } catch (error) {
    console.log(`keepUncommittedWork THREW ${N((error as Error).message.split('\n').slice(-1)[0])}`);
  }
  run(repo, 'git', 'worktree', 'remove', '--force', lane);
};
scene(9201, 'a file in the directory of the submodule, and an untracked file at the root', true);
scene(9202, 'a file in the directory of the submodule, and nothing else', false);
console.log('\n# the lanes were removed; the repositories stay under the temporary directory');
