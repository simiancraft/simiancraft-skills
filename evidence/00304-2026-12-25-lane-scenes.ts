/**
 * Lane scenes for pull request 304 (issue 296): the driver's own functions (`worktreeFor`,
 * `dirtyPaths`, `sh`, `checkoutAt`, `removeLane`) from the checkout named on the command line, run
 * against real linked worktrees in a temporary world. It imports nothing the change adds, so the
 * same file runs at the base and at the head and the two outputs compare line by line.
 *
 *   bun 00304-2026-12-25-lane-scenes.ts <checkout>
 *
 * Three worlds (lanes inside the checkout, lanes outside it, relative worktree paths), and in each:
 *   N  a lane used normally: cut, status, commit lookup, reuse, a push to a local bare remote, removal
 *   P  a lane whose `.git` pointer was replaced with one naming another repository
 *   C  a lane whose registration's `commondir` was redirected to another repository
 * The other repository is armed: its configuration names commands (a file-system monitor, pagers,
 * an editor, hooks, and more), each of which appends its own name to a marker file when git runs it.
 * Nothing here touches the checkout, the network, or any repository outside the temporary world.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const CHECKOUT = process.argv[2];
if (!CHECKOUT) throw new Error('usage: bun 00304-2026-12-25-lane-scenes.ts <checkout>');
const lib = (file: string) => import(join(CHECKOUT, 'skills', 'fix-github-issue', 'lib', file));
const { checkoutAt, dirtyPaths, removeLane, worktreeFor } = await lib('lane.ts');
const { sh } = await lib('shell.ts');

const ROOT = '/tmp/proof-296';
mkdirSync(ROOT, { recursive: true });

const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

/** Names for everything run-specific, so two runs print the same lines. */
const names = new Map<string, string>();
const show = (text: string) => {
  let out = text;
  for (const [value, name] of [...names.entries()].sort((a, b) => b[0].length - a[0].length))
    out = out.replaceAll(value, name);
  return out.replace(/\b[0-9a-f]{40}\b/g, '<some other commit>');
};

/** Every command the other repository's configuration names; each appends its own key to the marker. */
const ARMED = [
  'core.fsmonitor',
  'core.pager',
  'pager.status',
  'pager.rev-parse',
  'pager.update-ref',
  'core.editor',
  'core.sshCommand',
  'core.askPass',
  'diff.external',
  'core.alternateRefsCommand',
];
const HOOKS = [
  'reference-transaction',
  'pre-push',
  'post-index-change',
  'pre-commit',
  'post-checkout',
  'post-commit',
  'pre-auto-gc',
];

type Other = { gitDir: string; marker: string; refs: () => string };

function world(title: string, worktreeRoot: string, relative: boolean) {
  const W = realpathSync(mkdtempSync(join(ROOT, 'world-')));
  names.set(W, '<W>');
  const repo = join(W, 'repo');
  const remote = join(W, 'origin.git');
  git(W, 'init', '-q', '--bare', '-b', 'main', remote);
  git(W, 'clone', '-q', remote, repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  if (relative) git(repo, 'config', 'worktree.useRelativePaths', 'true');
  const base = git(repo, 'rev-parse', 'HEAD');
  names.set(base, '<base commit>');
  const logged: string[] = [];
  const ctx = {
    project: { remote: 'origin', baseBranch: 'main', worktreeRoot },
    repoRoot: repo,
    runId: 'this-run',
    dryRun: false,
    log: (line: string) => logged.push(line),
  };
  const admin = (issue: number) => join(repo, '.git', 'worktrees', `issue-${issue}`);

  console.log(`\n######## world: ${title}`);
  console.log(
    `  worktreeRoot: ${worktreeRoot}; worktree.useRelativePaths: ${relative ? 'true' : '(unset)'}`,
  );

  /** A second repository with the same history plus a commit of its own, armed. */
  function other(name: string): Other {
    const dir = join(W, name);
    git(W, 'clone', '-q', repo, dir);
    writeFileSync(join(dir, 'theirs.txt'), 'the other repository\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'theirs');
    names.set(git(dir, 'rev-parse', 'HEAD'), "<the other repository's commit>");
    const marker = join(W, `${name}.ran`);
    const bin = join(W, `${name}-bin`);
    const hooks = join(W, `${name}-hooks`);
    mkdirSync(bin);
    mkdirSync(hooks);
    const script = (file: string, key: string) => {
      writeFileSync(file, `#!/bin/sh\necho '${key}' >> '${marker}'\n`);
      chmodSync(file, 0o755);
    };
    for (const key of ARMED) {
      script(join(bin, key), key);
      git(dir, 'config', key, join(bin, key));
    }
    for (const hook of HOOKS) script(join(hooks, hook), `hook:${hook}`);
    git(dir, 'config', 'core.hooksPath', hooks);
    return { gitDir: join(dir, '.git'), marker, refs: () => git(dir, 'for-each-ref', '--format=%(refname) %(objectname)') };
  }

  const refsOf = () => ({
    repo: git(repo, 'for-each-ref', '--format=%(refname) %(objectname)'),
    remote: git(remote, 'for-each-ref', '--format=%(refname) %(objectname)'),
  });
  const added = (before: string, after: string) => {
    const had = new Set(before.split('\n'));
    const now = after.split('\n').filter((line) => line && !had.has(line));
    return now.length ? now.join(', ') : '(none)';
  };

  /** One driver call: what it returned or threw, then what ran and which refs moved because of it. */
  function attempt(label: string, call: () => unknown, o?: Other) {
    const mine = refsOf();
    const theirs = o?.refs() ?? '';
    logged.length = 0;
    let line: string;
    try {
      line = `returned ${JSON.stringify(call())}`;
    } catch (error) {
      line = `THREW ${String((error as Error).message)
        .split('\n')
        .map((part) => part.trim())
        .filter(Boolean)
        .join(' | ')}`;
    }
    console.log(`  ${label}`);
    console.log(`      ${show(line)}`);
    for (const said of logged) console.log(`      driver log: ${show(said.trim())}`);
    if (!o) return;
    const ran = existsSync(o.marker)
      ? [...new Set(readFileSync(o.marker, 'utf8').trim().split('\n'))].sort().join(', ')
      : '';
    if (ran) rmSync(o.marker);
    console.log(`      commands of the other repository that ran: ${ran || '(none)'}`);
    const now = refsOf();
    console.log(
      `      refs added or moved: this repository ${show(added(mine.repo, now.repo))}; its remote ${show(added(mine.remote, now.remote))}; the other repository ${show(added(theirs, o.refs()))}`,
    );
  }

  const files = (issue: number, dir: string) => {
    console.log(`      <lane>/.git holds: ${show(readFileSync(join(dir, '.git'), 'utf8').trim())}`);
    console.log(
      `      <registration>/gitdir holds: ${show(readFileSync(join(admin(issue), 'gitdir'), 'utf8').trim())}`,
    );
    console.log(
      `      <registration>/commondir holds: ${show(readFileSync(join(admin(issue), 'commondir'), 'utf8').trim())}`,
    );
  };

  // ---- N: a lane as the driver ordinarily uses it
  {
    const n = 40;
    console.log('\n==== scene N: a lane used normally');
    let dir = '';
    attempt('cut: worktreeFor(40)', () => {
      dir = worktreeFor(ctx, n);
      return dir;
    });
    files(n, dir);
    attempt('status: dirtyPaths(lane)', () => dirtyPaths(ctx, dir));
    attempt('commit lookup: sh git rev-parse HEAD', () => sh(ctx, ['git', 'rev-parse', 'HEAD'], dir, 1));
    attempt('reuse: worktreeFor(40) again', () => worktreeFor(ctx, n));
    writeFileSync(join(dir, 'work.txt'), 'a finished change\n');
    attempt('status with an untracked file: dirtyPaths(lane)', () => dirtyPaths(ctx, dir));
    git(dir, 'switch', '-q', '-c', 'fix/bound-40');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'fix: the change for 40');
    names.set(git(dir, 'rev-parse', 'HEAD'), "<the lane's commit>");
    attempt('commit lookup after a commit: sh git rev-parse HEAD', () =>
      sh(ctx, ['git', 'rev-parse', 'HEAD'], dir, 1),
    );
    attempt('branch lookup: sh git rev-parse --abbrev-ref HEAD', () =>
      sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], dir, 1),
    );
    attempt('write: sh git update-ref refs/loop/probe-40 HEAD', () =>
      sh(ctx, ['git', 'update-ref', 'refs/loop/probe-40', 'HEAD'], dir, 1),
    );
    const before = refsOf();
    attempt('push: sh git push origin HEAD:refs/heads/fix/bound-40', () =>
      sh(ctx, ['git', 'push', '-q', 'origin', 'HEAD:refs/heads/fix/bound-40'], dir, 1),
    );
    const after = refsOf();
    console.log(
      `      refs added: this repository ${show(added(before.repo, after.repo))}; its remote ${show(added(before.remote, after.remote))}`,
    );
    attempt('what the directory claims: checkoutAt(lane)', () => checkoutAt(dir));
    attempt('removal: removeLane(40, lane)', () => removeLane(ctx, n, dir));
    console.log(`      the lane directory exists afterwards: ${existsSync(dir)}`);
  }

  /** The steps a driver takes in a lane, against a lane a seat has tampered with. */
  function tampered(n: number, dir: string, o: Other) {
    console.log('  control, git left to find the repository itself: git status --porcelain in the lane');
    try {
      git(dir, 'status', '--porcelain');
    } catch {
      // the answer does not matter here, only what ran
    }
    const ran = existsSync(o.marker)
      ? [...new Set(readFileSync(o.marker, 'utf8').trim().split('\n'))].sort().join(', ')
      : '(none)';
    if (existsSync(o.marker)) rmSync(o.marker);
    console.log(`      commands of the other repository that ran: ${ran}`);
    attempt('status: dirtyPaths(lane)', () => dirtyPaths(ctx, dir), o);
    attempt('commit lookup: sh git rev-parse HEAD', () => sh(ctx, ['git', 'rev-parse', 'HEAD'], dir, 1), o);
    attempt(
      `write: sh git update-ref refs/loop/probe-${n} <base commit>`,
      () => sh(ctx, ['git', 'update-ref', `refs/loop/probe-${n}`, base], dir, 1),
      o,
    );
    attempt(
      `push: sh git push origin HEAD:refs/heads/probe-${n}`,
      () => sh(ctx, ['git', 'push', '-q', 'origin', `HEAD:refs/heads/probe-${n}`], dir, 1),
      o,
    );
    attempt(`reuse: worktreeFor(${n})`, () => worktreeFor(ctx, n), o);
    attempt('what the directory claims: checkoutAt(lane)', () => checkoutAt(dir), o);
    attempt(`removal: removeLane(${n}, lane)`, () => removeLane(ctx, n, dir), o);
    console.log(`      the lane directory exists afterwards: ${existsSync(dir)}`);
  }

  // ---- P: the lane's .git pointer replaced
  {
    const n = 20;
    console.log('\n==== scene P: a lane whose .git pointer was replaced');
    const dir = worktreeFor(ctx, n);
    writeFileSync(join(dir, 'untracked.txt'), 'the lane as the driver left it\n');
    const o = other('other-p');
    const pointer = readFileSync(join(dir, '.git'), 'utf8');
    writeFileSync(join(dir, '.git'), `gitdir: ${o.gitDir}\n`);
    names.set(o.gitDir, "<the other repository's .git>");
    files(n, dir);
    tampered(n, dir, o);
    writeFileSync(join(dir, '.git'), pointer);
    console.log('  the pointer put back as git wrote it');
    attempt('status: dirtyPaths(lane)', () => dirtyPaths(ctx, dir), o);
    attempt(
      `write: sh git update-ref refs/loop/restored-${n} <base commit>`,
      () => sh(ctx, ['git', 'update-ref', `refs/loop/restored-${n}`, base], dir, 1),
      o,
    );
    names.delete(o.gitDir);
  }

  // ---- C: the registration's commondir redirected
  {
    const n = 30;
    console.log("\n==== scene C: a lane whose registration's commondir was redirected");
    const dir = worktreeFor(ctx, n);
    writeFileSync(join(dir, 'untracked.txt'), 'the lane as the driver left it\n');
    const o = other('other-c');
    const commondir = readFileSync(join(admin(n), 'commondir'), 'utf8');
    writeFileSync(join(admin(n), 'commondir'), `${o.gitDir}\n`);
    names.set(o.gitDir, "<the other repository's .git>");
    files(n, dir);
    tampered(n, dir, o);
    writeFileSync(join(admin(n), 'commondir'), commondir);
    console.log('  commondir put back as git wrote it');
    attempt('status: dirtyPaths(lane)', () => dirtyPaths(ctx, dir), o);
    attempt(
      `write: sh git update-ref refs/loop/restored-${n} <base commit>`,
      () => sh(ctx, ['git', 'update-ref', `refs/loop/restored-${n}`, base], dir, 1),
      o,
    );
    names.delete(o.gitDir);
  }
  names.delete(W);
  names.delete(base);
}

console.log(`checkout commit: ${git(CHECKOUT, 'rev-parse', 'HEAD')}`);
console.log(`git: ${git(CHECKOUT, '--version')}; bun: ${Bun.version}`);
console.log('<W> is a new directory under /tmp/proof-296; commits are printed by name');
world('lanes inside the checkout', 'wt', false);
world('lanes outside the checkout', '../lanes', false);
world('relative worktree paths', 'wt', true);
