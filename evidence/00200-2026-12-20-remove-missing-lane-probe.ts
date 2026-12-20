/**
 * Probe for removeLane on a lane whose directory is gone.
 *
 * Run it against a checkout of the repository:
 *   LANE_TREE=/path/to/checkout bun run probe.ts
 *
 * Each scenario builds its own bare remote and clone in a temporary directory, cuts real linked
 * worktrees, deletes their directories, and calls the lane code of the checkout named by LANE_TREE.
 * Nothing is mocked: git is the real git, and the rescue write failure is a real ref conflict.
 * It prints what it observed and exits 0 only when every expectation of the fixed behavior holds.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tree = process.env.LANE_TREE;
if (!tree) throw new Error('set LANE_TREE to the checkout whose lane code is probed');
const lib = join(tree, 'skills', 'fix-github-issue', 'lib');
const { removeLane, removeStrayWorktrees } = await import(join(lib, 'lane.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { FakeTracker, fakeIssue } = await import(
  join(tree, 'skills', 'carve-github-issue', 'lib', 'fake-tracker.ts')
);

const run = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
const git = (cwd: string, ...args: string[]) => {
  const done = run(cwd, ...args);
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`);
  return done.stdout.toString().trim();
};

let failed = 0;
const expectThat = (what: string, ok: boolean) => {
  if (!ok) failed++;
  console.log(`    ${ok ? 'ok  ' : 'FAIL'}  ${what}`);
};

type Fixture = { scratch: string; repo: string; base: string; logs: string[] };

function fixture(): Fixture {
  const scratch = mkdtempSync(join(tmpdir(), 'probe-200-'));
  const repo = join(scratch, 'repo');
  git(scratch, 'init', '-q', '--bare', '-b', 'main', join(scratch, 'origin.git'));
  git(scratch, 'clone', '-q', join(scratch, 'origin.git'), repo);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(repo, 'fetch', '-q', 'origin');
  mkdirSync(join(repo, 'wt'), { recursive: true });
  return { scratch, repo, base: git(repo, 'rev-parse', 'HEAD'), logs: [] };
}

function contextFor(f: Fixture, issue: number) {
  return createContext({
    project: {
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
    },
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: { worker: { engine: 'fixture', model: 'unused' }, reviewer: { engine: 'fixture2' } },
    repoRoot: f.repo,
    invokeRoot: f.repo,
    promptsDirs: [join(lib, '..', 'prompts')],
    dryRun: false,
    runDir: join(f.scratch, 'runs'),
    botLogin: 'loop-bot',
    io: new FakeTracker('loop-bot', [fakeIssue(issue)]),
    log: (line: string) => f.logs.push(line),
    step: () => {},
  });
}

/** A linked worktree detached at the base, holding one commit nothing else references. */
function detachedLane(f: Fixture, name: string): { dir: string; sha: string } {
  const dir = join(f.repo, 'wt', name);
  git(f.repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', `only in ${name}`);
  return { dir, sha: git(dir, 'rev-parse', 'HEAD') };
}

const registrations = (f: Fixture, dir: string) =>
  git(f.repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line === `worktree ${dir}`).length;
const rescueRefs = (f: Fixture) =>
  git(f.repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/loop/rescued/');
/** Whether the commit object outlives a prune of everything no ref, reflog, or worktree HEAD holds. */
function survivesPrune(f: Fixture, sha: string): boolean {
  git(f.repo, 'reflog', 'expire', '--expire=now', '--all');
  git(f.repo, 'gc', '-q', '--prune=now');
  return run(f.repo, 'cat-file', '-e', `${sha}^{commit}`).exitCode === 0;
}
const show = (f: Fixture, label: string, value: unknown) =>
  console.log(`    ${label}: ${String(value).replaceAll(f.scratch, '<tmp>') || '(none)'}`);
const showLogs = (f: Fixture) => {
  for (const line of f.logs) console.log(`    log | ${line.trim().replaceAll(f.scratch, '<tmp>')}`);
};

console.log(`git: ${git(tree, '--version')}`);
console.log(`checkout: ${git(tree, 'rev-parse', 'HEAD')}`);
const dirty = git(tree, 'status', '--porcelain', '--untracked-files=no');
console.log(`tracked changes in checkout: ${dirty || '(none)'}`);
console.log(
  `lane.ts blob probed: ${git(tree, 'hash-object', join('skills', 'fix-github-issue', 'lib', 'lane.ts'))}`,
);

// 1. The production route: cleanup of an issue's scratch lanes reaches a lane whose directory is gone.
{
  console.log('\n1. removeStrayWorktrees: scratch lane, directory gone, detached commit only it holds');
  const f = fixture();
  const { dir, sha } = detachedLane(f, 'issue-300-before');
  rmSync(dir, { recursive: true, force: true });
  const removed = removeStrayWorktrees(contextFor(f, 300), 300);
  const refs = rescueRefs(f);
  showLogs(f);
  show(f, 'lanes removed', removed);
  show(f, 'registrations left', registrations(f, dir));
  show(f, 'rescue refs', refs);
  const kept = survivesPrune(f, sha);
  show(f, `commit ${sha.slice(0, 12)} after reflog expire and gc --prune=now`, kept ? 'present' : 'GONE');
  expectThat('the registration is dropped', removed === 1 && registrations(f, dir) === 0);
  expectThat(
    'a rescue ref resolves to the original commit',
    refs === `refs/loop/rescued/issue-300/${sha.slice(0, 12)} ${sha}`,
  );
  expectThat('the commit survives a prune', kept);
  rmSync(f.scratch, { recursive: true, force: true });
}

// 2. A real rescue write failure: a ref already sits where the rescue ref's directory must go.
{
  console.log('\n2. removeLane: directory gone, rescue ref cannot be written (real ref conflict)');
  const f = fixture();
  const { dir, sha } = detachedLane(f, 'issue-302');
  git(f.repo, 'update-ref', 'refs/loop/rescued/issue-302', f.base);
  rmSync(dir, { recursive: true, force: true });
  const direct = run(f.repo, 'update-ref', `refs/loop/rescued/issue-302/${sha.slice(0, 12)}`, sha);
  show(f, 'the same git update-ref by hand, exit code', direct.exitCode);
  show(f, 'its stderr', direct.stderr.toString().trim().replaceAll(sha.slice(0, 12), '<sha12>'));
  const started = Date.now();
  const went = removeLane(contextFor(f, 302), 302, dir);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  showLogs(f);
  show(f, 'removeLane returned', went);
  show(f, 'seconds taken', seconds);
  show(f, 'registrations left', registrations(f, dir));
  const head = git(f.repo, 'worktree', 'list', '--porcelain').includes(`HEAD ${sha}`);
  show(f, 'registration still records the commit as HEAD', head);
  const kept = survivesPrune(f, sha);
  show(f, `commit ${sha.slice(0, 12)} after reflog expire and gc --prune=now`, kept ? 'present' : 'GONE');
  expectThat('removeLane refuses', went === false);
  expectThat('the registration survives, HEAD and all', registrations(f, dir) === 1 && head);
  expectThat('the commit survives a prune', kept);
  rmSync(f.scratch, { recursive: true, force: true });
}

// 3. Preservation: a locked registration whose directory is gone is refused.
{
  console.log('\n3. removeLane: directory gone, registration locked');
  const f = fixture();
  const { dir, sha } = detachedLane(f, 'issue-303');
  git(f.repo, 'worktree', 'lock', dir);
  rmSync(dir, { recursive: true, force: true });
  const went = removeLane(contextFor(f, 303), 303, dir);
  showLogs(f);
  show(f, 'removeLane returned', went);
  show(f, 'registrations left', registrations(f, dir));
  show(f, 'rescue refs', rescueRefs(f));
  expectThat('removeLane refuses', went === false);
  expectThat('the registration survives', registrations(f, dir) === 1);
  expectThat('no rescue ref is written', rescueRefs(f) === '');
  expectThat('the commit survives a prune', survivesPrune(f, sha));
  rmSync(f.scratch, { recursive: true, force: true });
}

// 4. Preservation: two registrations naming one missing path are refused.
{
  console.log('\n4. removeLane: directory gone, two registrations name the path');
  const f = fixture();
  const first = detachedLane(f, 'issue-304-a');
  const second = detachedLane(f, 'issue-304-b');
  // The second moves onto the first's vacated path and is repaired there, then moves away too.
  renameSync(first.dir, join(f.scratch, 'away-a'));
  renameSync(second.dir, first.dir);
  run(f.repo, 'worktree', 'repair', first.dir);
  renameSync(first.dir, join(f.scratch, 'away-b'));
  show(f, 'registrations naming the path before the call', registrations(f, first.dir));
  const went = removeLane(contextFor(f, 304), 304, first.dir);
  showLogs(f);
  show(f, 'removeLane returned', went);
  show(f, 'registrations left', registrations(f, first.dir));
  show(f, 'rescue refs', rescueRefs(f));
  expectThat('removeLane refuses', went === false);
  expectThat('both registrations survive', registrations(f, first.dir) === 2);
  expectThat('no rescue ref is written', rescueRefs(f) === '');
  rmSync(f.scratch, { recursive: true, force: true });
}

// 5. Preservation: a HEAD the base already contains needs no rescue ref.
{
  console.log('\n5. removeLane: directory gone, detached HEAD is the base tip');
  const f = fixture();
  const dir = join(f.repo, 'wt', 'issue-305');
  git(f.repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
  rmSync(dir, { recursive: true, force: true });
  const went = removeLane(contextFor(f, 305), 305, dir);
  showLogs(f);
  show(f, 'removeLane returned', went);
  show(f, 'registrations left', registrations(f, dir));
  show(f, 'rescue refs', rescueRefs(f));
  expectThat('the registration is dropped', went === true && registrations(f, dir) === 0);
  expectThat('no rescue ref is written', rescueRefs(f) === '');
  rmSync(f.scratch, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'every expectation held' : `${failed} expectation(s) FAILED`}`);
process.exit(failed === 0 ? 0 : 1);
