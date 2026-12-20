/**
 * Probe: what lane removal does to a linked lane whose own root is a bare repository.
 *
 * Usage: bun probe.ts <checkout-root>
 *
 * Imports the lane code from <checkout-root>, builds a real remote, clone, and lanes in a temporary
 * directory, and removes each lane through `removeWorktree`, the public entry point that reaches
 * `removeLane`. It asserts nothing: it prints what is on disk before and after each call, so the same
 * script run against two checkouts shows the difference between them.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const lib = (path: string) => import(join(root, 'skills', path));
const { removeWorktree, nestedCheckout } = await lib('fix-github-issue/lib/lane.ts');
const { createContext } = await lib('fix-github-issue/lib/context.ts');
const { FakeTracker, fakeIssue } = await lib('carve-github-issue/lib/fake-tracker.ts');

const scratch = mkdtempSync(join(tmpdir(), 'root-bare-probe-'));
const repo = join(scratch, 'repo');
const origin = join(scratch, 'origin.git');
const shown = (text: string) => text.replaceAll(scratch, '<scratch>');
const say = (line = '') => console.log(shown(line));

const run = (cwd: string, ...args: string[]) => {
  const result = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  return {
    code: result.exitCode,
    out: result.stdout.toString().trim(),
    err: result.stderr.toString().trim(),
  };
};
const git = (cwd: string, ...args: string[]) => {
  const result = run(cwd, ...args);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.err}`);
  return result.out;
};
/** A git command whose failure is a finding, not an error. */
const ask = (cwd: string, ...args: string[]) => {
  const result = run(cwd, ...args);
  return result.code === 0
    ? result.out
    : `(exit ${result.code}) ${result.err.split('\n')[0] ?? ''}`;
};
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const entries = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).sort().join(' ') || '(empty)' : '(the directory is gone)';
const registered = (dir: string) =>
  git(repo, 'worktree', 'list', '--porcelain').split('\n').includes(`worktree ${dir}`);

git(scratch, 'init', '-q', '--bare', '-b', 'main', origin);
git(scratch, 'clone', '-q', origin, repo);
writeFileSync(join(repo, 'a.txt'), 'one\n');
git(repo, 'add', '.');
git(repo, 'commit', '-q', '-m', 'one');
git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');

const project = {
  name: 'Probe',
  repo: 'o/probe',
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
};

function context(issue: number, logged: string[]) {
  return createContext({
    project,
    knobs: {
      autoMerge: 'never',
      maxReviewRounds: 3,
      checksTimeoutMinutes: 1,
      smokeTimeoutMinutes: 1,
    },
    seats: { worker: { engine: 'fixture', model: 'unused' }, reviewer: { engine: 'fixture2' } },
    repoRoot: repo,
    invokeRoot: repo,
    promptsDirs: [join(root, 'skills', 'fix-github-issue', 'prompts')],
    dryRun: false,
    runDir: join(scratch, 'runs'),
    botLogin: 'loop-bot',
    io: new FakeTracker('loop-bot', [fakeIssue(issue)]),
    log: (line: string) => logged.push(line),
    step: () => {},
  });
}

/** A lane as the pipeline cuts one: a linked worktree at <repo>/wt/issue-<n>, detached at the base. */
function lane(issue: number): string {
  const dir = join(repo, 'wt', `issue-${issue}`);
  mkdirSync(join(repo, 'wt'), { recursive: true });
  git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
  return dir;
}

/** A commit written into the repository at `gitDir` alone: no other repository holds it. */
function loneCommit(gitDir: string, ref: string): string {
  const bare = (...args: string[]) => git(scratch, '--git-dir', gitDir, ...args);
  const blobFile = join(scratch, `${ref}.blob`);
  writeFileSync(blobFile, `only in ${ref}\n`);
  const blob = bare('hash-object', '-w', blobFile);
  const treeFile = join(scratch, `${ref}.tree`);
  writeFileSync(treeFile, `100644 blob ${blob}\tonly.txt\n`);
  const tree = Bun.spawnSync(['git', '--git-dir', gitDir, 'mktree'], {
    stdin: Bun.file(treeFile),
    stdout: 'pipe',
  })
    .stdout.toString()
    .trim();
  const commit = bare(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit-tree',
    tree,
    '-m',
    `only in ${ref}`,
  );
  bare('update-ref', `refs/heads/${ref}`, commit);
  return commit;
}

function remove(issue: number, dir: string) {
  const logged: string[] = [];
  say(`  nestedCheckout(lane)        : ${String(nestedCheckout(dir))}`);
  const removed = removeWorktree(context(issue, logged), issue);
  say(`  removeWorktree(ctx, ${issue})    : ${removed} lane(s) removed`);
  for (const line of logged) say(`  log                         : ${line.trim()}`);
  say(`  lane directory after        : ${existsSync(dir) ? 'present' : 'GONE'}`);
  say(`  lane entries after          : ${entries(dir)}`);
  say(`  registered worktree after   : ${registered(dir) ? 'yes' : 'no'}`);
}

say(`lane code under probe: ${ask(root, 'rev-parse', 'HEAD')}`);
say(`lane.ts blob         : ${ask(root, 'hash-object', 'skills/fix-github-issue/lib/lane.ts')}`);
say(`git                  : ${ask(root, '--version')}`);
say();

{
  say('CASE A: a bare repository initialized at the lane root, the linked .git file left in place');
  const dir = lane(301);
  const linkBefore = sha256(join(dir, '.git'));
  git(scratch, 'init', '-q', '--bare', dir);
  const lone = loneCommit(dir, 'only-here');
  say(`  lane                        : ${dir}`);
  say(`  lane entries before         : ${entries(dir)}`);
  say(
    `  .git file unchanged by init : ${sha256(join(dir, '.git')) === linkBefore ? 'yes' : 'NO'} (sha256 ${linkBefore.slice(0, 16)})`,
  );
  say(
    `  git toplevel from the lane  : ${ask(dir, 'rev-parse', '--path-format=absolute', '--show-toplevel')}`,
  );
  say(`  registered worktree before  : ${registered(dir) ? 'yes' : 'no'}`);
  say(`  commit held only by the bare: ${lone} (refs/heads/only-here)`);
  say(`  that commit in the clone    : ${ask(repo, 'cat-file', '-t', lone)}`);
  say(`  that commit in the remote   : ${ask(scratch, '--git-dir', origin, 'cat-file', '-t', lone)}`);
  remove(301, dir);
  say(
    `  bare ref after              : ${ask(scratch, '--git-dir', dir, 'rev-parse', 'refs/heads/only-here')}`,
  );
  say(
    `  bare commit object after    : ${ask(scratch, '--git-dir', dir, 'cat-file', '-t', lone)}`,
  );
  say(
    `  .git file after             : ${existsSync(join(dir, '.git')) ? (sha256(join(dir, '.git')) === linkBefore ? 'unchanged' : 'CHANGED') : 'gone'}`,
  );
  say();
}

{
  say('CASE B: an ordinary linked lane');
  const dir = lane(302);
  say(`  lane                        : ${dir}`);
  say(`  lane entries before         : ${entries(dir)}`);
  say(`  registered worktree before  : ${registered(dir) ? 'yes' : 'no'}`);
  remove(302, dir);
  say();
}

{
  say('CASE C: a bare repository one directory below the lane root (the descendant scan)');
  const dir = lane(303);
  const inner = join(dir, 'vendor', 'inner.git');
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  git(scratch, 'init', '-q', '--bare', inner);
  const lone = loneCommit(inner, 'only-below');
  say(`  lane                        : ${dir}`);
  say(`  lane entries before         : ${entries(dir)}`);
  say(`  commit held only by the bare: ${lone} (refs/heads/only-below)`);
  remove(303, dir);
  say(
    `  bare ref after              : ${ask(scratch, '--git-dir', inner, 'rev-parse', 'refs/heads/only-below')}`,
  );
  say();
}

{
  say('CASE D: a lane root that only looks like a git directory (a HEAD file, objects/, refs/; no repository)');
  const dir = lane(304);
  writeFileSync(join(dir, 'HEAD'), 'not a repository\n');
  mkdirSync(join(dir, 'objects'));
  mkdirSync(join(dir, 'refs'));
  say(`  lane                        : ${dir}`);
  say(`  lane entries before         : ${entries(dir)}`);
  remove(304, dir);
  say();
}

rmSync(scratch, { recursive: true, force: true });
