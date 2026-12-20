/**
 * Independent probe for simiancraft/simiancraft-skills#199.
 *
 * Usage: bun probe.ts <checkout>
 *
 * Imports resetLane and worktreeAtPullRequest from <checkout>/skills/fix-github-issue/lib/lane.ts and
 * drives them against real git repositories in a temporary directory, one fresh origin and clone per
 * scenario. Prints a transcript; asserts nothing, so the same script runs against the base and the head.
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

say(`probe for #199 against ${raw(checkout, ['rev-parse', 'HEAD']).out}`);
say(`lane.ts blob ${raw(checkout, ['hash-object', 'skills/fix-github-issue/lib/lane.ts']).out}`);
say(`${raw(checkout, ['--version']).out}, bun ${Bun.version}`);
say('<BASE> is the base commit, <TIP> the detached commit under test, <name:12> its first 12 characters.');

scenario('S1 redrive: detached tip named only by a stale tracking ref', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 1);
  const sha = detachedTip(f, dir, 'gone', true);
  git(f.repo, 'push', '-q', 'origin', 'origin/main:refs/heads/fix/x-1');
  before(f, dir, sha);
  call(f, "worktreeAtPullRequest(ctx, 1, 'fix/x-1')", lines, () =>
    worktreeAtPullRequest(context(f, 1, lines), 1, 'fix/x-1'),
  );
  after(f, dir, sha);
});

scenario('S2 reset: detached tip named only by a stale tracking ref', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 2);
  const sha = detachedTip(f, dir, 'gone', true);
  before(f, dir, sha);
  call(f, 'resetLane(ctx, 2, lane)', lines, () => resetLane(context(f, 2, lines), 2, dir));
  after(f, dir, sha);
});

scenario('S3 redrive: the rescue ref cannot be written (a real ref conflict, no stub)', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 3);
  const sha = detachedTip(f, dir, 'gone', true);
  git(f.repo, 'push', '-q', 'origin', 'origin/main:refs/heads/fix/x-3');
  // A ref where the rescue ref's directory must go: git refuses refs/loop/rescued/issue-3/<sha>.
  git(f.repo, 'update-ref', 'refs/loop/rescued/issue-3', git(f.repo, 'rev-parse', 'origin/main'));
  before(f, dir, sha);
  call(f, "worktreeAtPullRequest(ctx, 3, 'fix/x-3')", lines, () =>
    worktreeAtPullRequest(context(f, 3, lines), 3, 'fix/x-3'),
  );
  after(f, dir, sha);
});

scenario('S4 reset: the rescue ref cannot be written (a real ref conflict, no stub)', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 4);
  const sha = detachedTip(f, dir, 'gone', true);
  git(f.repo, 'update-ref', 'refs/loop/rescued/issue-4', git(f.repo, 'rev-parse', 'origin/main'));
  before(f, dir, sha);
  call(f, 'resetLane(ctx, 4, lane)', lines, () => resetLane(context(f, 4, lines), 4, dir));
  after(f, dir, sha);
});

scenario('S5 ordinary redrive: lane detached at a base the remote has since moved past', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 5);
  const sha = git(dir, 'rev-parse', 'HEAD');
  advanceBase(f);
  git(f.repo, 'fetch', '-q', 'origin');
  git(f.repo, 'push', '-q', 'origin', 'origin/main:refs/heads/fix/x-5');
  // The local main branch contains the old base; drop it so only the fetched base can vouch.
  git(f.repo, 'checkout', '-q', '--detach');
  git(f.repo, 'branch', '-q', '-D', 'main');
  before(f, dir, sha);
  call(f, "worktreeAtPullRequest(ctx, 5, 'fix/x-5')", lines, () =>
    worktreeAtPullRequest(context(f, 5, lines), 5, 'fix/x-5'),
  );
  after(f, dir, sha);
});

scenario('S6 ordinary reset: lane detached at a base the remote has since moved past, scratch file left', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 6);
  const sha = git(dir, 'rev-parse', 'HEAD');
  advanceBase(f);
  git(f.repo, 'checkout', '-q', '--detach');
  git(f.repo, 'branch', '-q', '-D', 'main');
  writeFileSync(join(dir, 'scratch.txt'), 'a dead attempt left this\n');
  before(f, dir, sha);
  call(f, 'resetLane(ctx, 6, lane)', lines, () => resetLane(context(f, 6, lines), 6, dir));
  after(f, dir, sha);
});

scenario('S7 side effect: detached tip on a LIVE remote branch, redriven twice', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 7);
  const sha = detachedTip(f, dir, 'live', false);
  git(f.repo, 'push', '-q', 'origin', 'origin/main:refs/heads/fix/x-7');
  before(f, dir, sha);
  call(f, "worktreeAtPullRequest(ctx, 7, 'fix/x-7'), first pass", lines, () =>
    worktreeAtPullRequest(context(f, 7, lines), 7, 'fix/x-7'),
  );
  show(f, 'repo', f.repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/loop/');
  git(dir, 'checkout', '-q', '--detach', sha);
  call(f, 'the same call again, lane detached on <TIP> again', lines, () =>
    worktreeAtPullRequest(context(f, 7, lines), 7, 'fix/x-7'),
  );
  after(f, dir, sha);
});

scenario('S8 redrive: detached tip also held by the local pull request branch the redrive resets', (f) => {
  const lines: string[] = [];
  const dir = lane(f, 8);
  const sha = detachedTip(f, dir, 'gone', true);
  git(f.repo, 'push', '-q', 'origin', 'origin/main:refs/heads/fix/x-8');
  git(f.repo, 'branch', '-q', 'fix/x-8', sha);
  before(f, dir, sha);
  call(f, "worktreeAtPullRequest(ctx, 8, 'fix/x-8')", lines, () =>
    worktreeAtPullRequest(context(f, 8, lines), 8, 'fix/x-8'),
  );
  after(f, dir, sha);
});
