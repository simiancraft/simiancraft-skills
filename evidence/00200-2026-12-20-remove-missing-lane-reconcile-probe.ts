/**
 * Probe for the start-of-run reconcile pass reaching a scratch lane whose directory is gone.
 *
 * Run it against a checkout of the repository:
 *   LANE_TREE=/path/to/checkout bun run probe-reconcile.ts
 *
 * It builds a bare remote and a clone in a temporary directory, cuts a real linked worktree, deletes
 * its directory, and calls `reconcile` from the checkout named by LANE_TREE. Git is the real git; the
 * issue tracker is the repository's own in-memory fake, holding one open issue with no claim on it.
 * It prints what it observed and exits 0 only when every expectation of the fixed behavior holds.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tree = process.env.LANE_TREE;
if (!tree) throw new Error('set LANE_TREE to the checkout whose lane code is probed');
const lib = join(tree, 'skills', 'fix-github-issue', 'lib');
const { reconcile } = await import(join(lib, 'resume.ts'));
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

{
  console.log('\nreconcile: scratch lane of an unclaimed issue, directory gone, detached commit only it holds');
  const f = fixture();
  const { dir, sha } = detachedLane(f, 'issue-306-before');
  rmSync(dir, { recursive: true, force: true });
  reconcile(contextFor(f, 306), new Set());
  const refs = rescueRefs(f);
  showLogs(f);
  show(f, 'registrations left', registrations(f, dir));
  show(f, 'rescue refs', refs);
  const kept = survivesPrune(f, sha);
  show(f, `commit ${sha.slice(0, 12)} after reflog expire and gc --prune=now`, kept ? 'present' : 'GONE');
  expectThat('the registration is dropped', registrations(f, dir) === 0);
  expectThat(
    'a rescue ref resolves to the original commit',
    refs === `refs/loop/rescued/issue-306/${sha.slice(0, 12)} ${sha}`,
  );
  expectThat('the commit survives a prune', kept);
  rmSync(f.scratch, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'every expectation held' : `${failed} expectation(s) FAILED`}`);
process.exit(failed === 0 ? 0 : 1);
