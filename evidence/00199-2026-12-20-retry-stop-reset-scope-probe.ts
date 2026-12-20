/**
 * Reset-scope probe for simiancraft/simiancraft-skills#199.
 *
 * Usage: bun <this file> <checkout>
 *
 * Asks one question of `resetLane` from <checkout>/skills/fix-github-issue/lib/lane.ts: when git
 * refuses the rescue ref, which lanes make it throw and which only make it log? Each scenario is a
 * fresh origin and clone in a temporary directory with a commit NO remote has, and a ref at
 * refs/loop/rescued/issue-<n> that makes git answer `cannot lock ref`. Prints a transcript and
 * asserts nothing. The fixture helpers are those of the function-level probe stored beside it.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');
const lib = join(checkout, 'skills/fix-github-issue/lib');
const { resetLane, worktreeAtPullRequest } = await import(join(lib, 'lane.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { FakeTracker, fakeIssue } = await import(
  join(checkout, 'skills/carve-github-issue/lib/fake-tracker.ts')
);

const say = (line = '') => console.log(line);
const raw = (cwd: string, args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  return {
    code: run.exitCode,
    out: run.stdout.toString().trim(),
    err: run.stderr.toString().trim(),
  };
};
/** Setup: must succeed, prints nothing. */
const git = (cwd: string, ...args: string[]) => {
  const run = raw(cwd, args);
  if (run.code !== 0) throw new Error(`git ${args.join(' ')}: ${run.err}`);
  return run.out;
};

type Fixture = { scratch: string; repo: string; origin: string; names: Map<string, string> };
/** Evidence: prints the command and whatever it answered, with temporary paths and SHAs named. */
const show = (f: Fixture, where: string, cwd: string, ...args: string[]) => {
  const run = raw(cwd, args);
  say(`  ${where}$ git ${tidy(f, args.join(' '))}`);
  const text = [run.out, run.err].filter(Boolean).join('\n');
  for (const line of (text || '(no output)').split('\n')) say(`      ${tidy(f, line)}`);
  if (run.code !== 0) say(`      [exit ${run.code}]`);
  return run;
};
const tidy = (f: Fixture, text: string) => {
  let out = text.replaceAll(f.scratch, '<tmp>');
  for (const [sha, name] of f.names) {
    out = out.replaceAll(sha, `<${name}>`).replaceAll(sha.slice(0, 12), `<${name}:12>`);
  }
  return out;
};

function fixture(): Fixture {
  const scratch = mkdtempSync(join(tmpdir(), 'probe-199-'));
  const origin = join(scratch, 'origin.git');
  const repo = join(scratch, 'repo');
  git(scratch, 'init', '-q', '--bare', '-b', 'main', origin);
  git(scratch, 'clone', '-q', origin, repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const names = new Map<string, string>([[git(repo, 'rev-parse', 'HEAD'), 'BASE']]);
  return { scratch, repo, origin, names };
}

function context(f: Fixture, issue: number, lines: string[]) {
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
    log: (line: string) => lines.push(line),
    step: () => {},
  });
}

/** A lane as the pipeline cuts one: a linked worktree detached at the base. */
function lane(f: Fixture, issue: number): string {
  const dir = join(f.repo, 'wt', `issue-${issue}`);
  mkdirSync(join(f.repo, 'wt'), { recursive: true });
  git(f.repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
  return dir;
}

/** A commit on the detached lane, pushed to a branch; `deleteUpstream` then removes that branch from a second clone. */
function detachedTip(f: Fixture, dir: string, name: string, deleteUpstream: boolean): string {
  writeFileSync(join(dir, 'detached.txt'), `${name}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'detached work');
  const sha = git(dir, 'rev-parse', 'HEAD');
  f.names.set(sha, 'TIP');
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${name}`);
  if (deleteUpstream) {
    const second = join(f.scratch, 'second');
    git(f.scratch, 'clone', '-q', f.origin, second);
    git(second, 'push', '-q', 'origin', '--delete', name);
    rmSync(second, { recursive: true, force: true });
  }
  return sha;
}

/** Moves the base forward upstream from a second clone, so the lane's base is behind it. */
function advanceBase(f: Fixture): void {
  const second = join(f.scratch, 'advance');
  git(f.scratch, 'clone', '-q', f.origin, second);
  writeFileSync(join(second, 'b.txt'), 'two\n');
  git(second, 'add', '.');
  git(second, 'commit', '-q', '-m', 'two');
  git(second, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  f.names.set(git(second, 'rev-parse', 'HEAD'), 'BASE2');
  rmSync(second, { recursive: true, force: true });
}

function before(f: Fixture, dir: string, sha: string): void {
  say('  -- before the call');
  show(f, 'lane', dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  show(f, 'lane', dir, 'rev-list', '--count', 'HEAD', '--not', '--remotes');
  show(f, 'repo', f.repo, 'for-each-ref', '--contains', sha, '--format=%(refname)');
  show(f, 'repo', f.repo, 'ls-remote', '--heads', 'origin');
}

function call(f: Fixture, what: string, lines: string[], run: () => unknown): void {
  say(`  -- ${what}`);
  const started = Date.now();
  try {
    const out = run();
    say(`      returned ${out === undefined ? 'undefined' : tidy(f, String(out))}`);
  } catch (error) {
    for (const line of String((error as Error).message).split('\n'))
      say(`      THREW ${tidy(f, line)}`);
  }
  say(`      took ${((Date.now() - started) / 1000).toFixed(1)} s`);
  for (const line of lines.splice(0).flatMap((entry) => entry.split('\n')))
    say(`      log: ${tidy(f, line)}`);
}

/** Prunes stale tracking refs, expires every reflog, collects garbage, then asks whether the commit still exists. */
function after(f: Fixture, dir: string, sha: string): void {
  say('  -- after: prune stale tracking refs, expire reflogs, collect garbage');
  show(f, 'repo', f.repo, 'remote', 'prune', 'origin');
  git(f.repo, 'reflog', 'expire', '--expire=now', '--all');
  git(f.repo, 'gc', '-q', '--prune=now');
  show(f, 'repo', f.repo, 'for-each-ref', '--contains', sha, '--format=%(refname)');
  show(f, 'repo', f.repo, 'cat-file', '-t', sha);
  show(f, 'repo', f.repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/loop/');
  show(f, 'repo', f.repo, 'worktree', 'list', '--porcelain');
  if (existsSync(dir)) {
    show(f, 'lane', dir, 'rev-parse', '--abbrev-ref', 'HEAD');
    show(f, 'lane', dir, 'rev-parse', 'HEAD');
    show(f, 'lane', dir, 'status', '--porcelain');
  } else say('      (the lane directory is gone)');
}

function scenario(title: string, run: (f: Fixture) => void): void {
  say(`\n=== ${title}`);
  const f = fixture();
  try {
    run(f);
  } finally {
    rmSync(f.scratch, { recursive: true, force: true });
  }
}

/** A commit on the lane that is pushed nowhere. */
function unpushed(f: Fixture, dir: string): string {
  writeFileSync(join(dir, 'local.txt'), 'work\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'local work');
  const sha = git(dir, 'rev-parse', 'HEAD');
  f.names.set(sha, 'TIP');
  return sha;
}
const refuse = (f: Fixture, issue: number) =>
  git(f.repo, 'update-ref', `refs/loop/rescued/issue-${issue}`, git(f.repo, 'rev-parse', 'origin/main'));

say(`reset-scope probe for #199 against ${raw(checkout, ['rev-parse', 'HEAD']).out}`);
say(`lane.ts blob ${raw(checkout, ['hash-object', 'skills/fix-github-issue/lib/lane.ts']).out}`);
say(`${raw(checkout, ['--version']).out}, bun ${Bun.version}`);
say('<BASE> is the base commit, <TIP> the commit under test, <name:12> its first 12 characters.');

scenario('N1 detached on a commit no remote has and nothing else holds: the rescue ref cannot be written', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 31);
  const sha = unpushed(f, dir);
  refuse(f, 31);
  before(f, dir, sha);
  call(f, 'resetLane(ctx, 31, lane)', lines, () => resetLane(context(f, 31, lines), 31, dir));
  after(f, dir, sha);
});

scenario('N2 detached on a commit no remote has, which a local branch also holds: the rescue ref cannot be written', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 32);
  const sha = unpushed(f, dir);
  git(f.repo, 'branch', '-q', 'holder', sha);
  refuse(f, 32);
  before(f, dir, sha);
  call(f, 'resetLane(ctx, 32, lane)', lines, () => resetLane(context(f, 32, lines), 32, dir));
  after(f, dir, sha);
});

scenario('N3 on a branch with a commit no remote has: the rescue ref cannot be written', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 33);
  git(dir, 'switch', '-q', '-c', 'fix/x-33');
  const sha = unpushed(f, dir);
  refuse(f, 33);
  before(f, dir, sha);
  call(f, 'resetLane(ctx, 33, lane)', lines, () => resetLane(context(f, 33, lines), 33, dir));
  after(f, dir, sha);
});

scenario('N4 detached on a commit no remote has and nothing else holds: the rescue ref can be written', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 34);
  const sha = unpushed(f, dir);
  before(f, dir, sha);
  call(f, 'resetLane(ctx, 34, lane)', lines, () => resetLane(context(f, 34, lines), 34, dir));
  after(f, dir, sha);
});
