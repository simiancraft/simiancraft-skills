/**
 * Retry-path probe for simiancraft/simiancraft-skills#199.
 *
 * Usage: bun <this file> <checkout>
 *
 * Calls the real exported `fixIssue` from <checkout>/skills/fix-github-issue/lib/pipeline.ts on a
 * lane that is already detached on a commit only a stale remote-tracking ref names, with a coder
 * that fails the way an upstream refusal does. Nothing inside the checkout's code is stubbed or
 * spied on: the 60 s backoff before a retry is waited out, and git's own retries of a refused ref
 * write are waited out. The probe asserts nothing and prints a transcript, so the same file runs on
 * any commit.
 *
 * What stands in for the outside world, so it can be judged:
 * - the tracker is the repository's own in-memory FakeTracker;
 * - `gh` is a script placed first on PATH that records its arguments, prints `[]`, and exits 0, so
 *   no call reaches GitHub; every call it received is printed;
 * - the coder is the repository's fixture engine running a shell script. Each turn appends a line to
 *   a file, prints `service unavailable`, and exits 1. A SECOND turn, when one starts, first cuts a
 *   branch from the base (`git switch -c second-turn-<n> origin/main`), which moves HEAD off the
 *   commit it found. That is a modelled coder, chosen to show what a second turn can do to a HEAD
 *   nothing else holds; a coder that cut its branch from HEAD instead would carry the commit along.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');

// `gh` must be the recording script before any module that shells out is loaded, so the probe runs
// itself once more with PATH already changed.
if (!process.env.PROBE_GH_LOG) {
  const bin = mkdtempSync(join(tmpdir(), 'probe-199-gh-'));
  const ghLog = join(bin, 'calls.txt');
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "gh $*" >> '${ghLog}'\necho '[]'\nexit 0\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(ghLog, '');
  const child = Bun.spawnSync(['bun', import.meta.path, checkout], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PROBE_GH_LOG: ghLog, PROBE_GH_BIN: bin },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  rmSync(bin, { recursive: true, force: true });
  process.exit(child.exitCode);
}
const ghLog = process.env.PROBE_GH_LOG;
const ghBin = process.env.PROBE_GH_BIN ?? '';

const lib = join(checkout, 'skills/fix-github-issue/lib');
const { fixIssue } = await import(join(lib, 'pipeline.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { RETRY_BACKOFF_MS } = await import(join(lib, 'agent.ts'));
const { FakeTracker, fakeIssue } = await import(
  join(checkout, 'skills/carve-github-issue/lib/fake-tracker.ts')
);

const say = (line = '') => console.log(line);
const raw = (cwd: string, args: string[]) => {
  const run = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  return { code: run.exitCode, out: run.stdout.toString().trim(), err: run.stderr.toString().trim() };
};
const git = (cwd: string, ...args: string[]) => {
  const run = raw(cwd, args);
  if (run.code !== 0) throw new Error(`git ${args.join(' ')}: ${run.err}`);
  return run.out;
};

type Mode = 'stale-tip' | 'at-base';

async function scenario(title: string, issue: number, mode: Mode, refuseRescue: boolean): Promise<void> {
  say(`\n=== ${title}`);
  const scratch = mkdtempSync(join(tmpdir(), 'probe-199-retry-'));
  const names = new Map<string, string>();
  const tidy = (text: string) => {
    let out = text.replaceAll(scratch, '<tmp>').replaceAll(checkout, '<checkout>').replaceAll(ghBin, '<gh>');
    for (const [sha, name] of names)
      out = out.replaceAll(sha, `<${name}>`).replaceAll(sha.slice(0, 12), `<${name}:12>`);
    return out;
  };
  const show = (where: string, cwd: string, ...args: string[]) => {
    const run = raw(cwd, args);
    say(`  ${where}$ git ${tidy(args.join(' '))}`);
    for (const line of ([run.out, run.err].filter(Boolean).join('\n') || '(no output)').split('\n'))
      say(`      ${tidy(line)}`);
    if (run.code !== 0) say(`      [exit ${run.code}]`);
  };
  try {
    const origin = join(scratch, 'origin.git');
    const repo = join(scratch, 'repo');
    git(scratch, 'init', '-q', '--bare', '-b', 'main', origin);
    git(scratch, 'clone', '-q', origin, repo);
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'one');
    git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    names.set(git(repo, 'rev-parse', 'HEAD'), 'BASE');

    // The lane as the pipeline cuts one: a linked worktree detached at the base.
    const dir = join(repo, 'wt', `issue-${issue}`);
    mkdirSync(join(repo, 'wt'), { recursive: true });
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    if (mode === 'stale-tip') {
      // One commit on the detached lane, pushed to a branch a second clone then deletes.
      writeFileSync(join(dir, 'detached.txt'), 'work\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'detached work');
      git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/gone');
      const second = join(scratch, 'second');
      git(scratch, 'clone', '-q', origin, second);
      git(second, 'push', '-q', 'origin', '--delete', 'gone');
      rmSync(second, { recursive: true, force: true });
    }
    const tip = git(dir, 'rev-parse', 'HEAD');
    if (!names.has(tip)) names.set(tip, 'TIP');
    const blocker = `refs/loop/rescued/issue-${issue}`;
    if (refuseRescue) git(repo, 'update-ref', blocker, git(repo, 'rev-parse', 'origin/main'));

    // The coder: the fixture engine copies the answer, then runs the script beside it.
    const answer = join(scratch, `retry-${issue}.json`);
    const turns = join(scratch, `turns-${issue}.txt`);
    writeFileSync(answer, JSON.stringify({ issue, verdict: 'failed', reason: 'unused' }));
    writeFileSync(turns, '');
    writeFileSync(
      answer.replace(/\.json$/, '.coder.sh'),
      [
        `n=$(( $(wc -l < '${turns}') + 1 ))`,
        `echo "turn $n started: HEAD is $(git rev-parse HEAD) ($(git rev-parse --abbrev-ref HEAD))" >> '${turns}'`,
        'if [ "$n" -ge 2 ]; then',
        `  git switch -q -c second-turn-${issue} origin/main`,
        `  echo "turn $n cut a branch from the base: HEAD is $(git rev-parse HEAD) ($(git rev-parse --abbrev-ref HEAD))" >> '${turns}'`,
        'fi',
        'echo "service unavailable"',
        'exit 1',
        '',
      ].join('\n'),
    );

    say('  -- before the call');
    show('lane', dir, 'rev-parse', '--abbrev-ref', 'HEAD');
    show('lane', dir, 'rev-parse', 'HEAD');
    show('lane', dir, 'rev-list', '--count', 'HEAD', '--not', '--remotes');
    show('repo', repo, 'for-each-ref', '--contains', tip, '--format=%(refname)');
    show('repo', repo, 'ls-remote', '--heads', 'origin');
    show('repo', repo, 'for-each-ref', '--format=%(refname)', 'refs/loop/');

    const lines: string[] = [];
    const ctx = createContext({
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
      seats: { worker: { engine: 'fixture', model: answer }, reviewer: { engine: 'fixture2' } },
      repoRoot: repo,
      invokeRoot: repo,
      promptsDirs: [join(lib, '..', 'prompts')],
      dryRun: false,
      runDir: join(scratch, 'runs'),
      botLogin: 'loop-bot',
      io: new FakeTracker('loop-bot', [fakeIssue(issue)]),
      log: (line: string) => lines.push(`${((Date.now() - started) / 1000).toFixed(0).padStart(3)} s  ${line}`),
      step: () => {},
    });

    const ghBefore = readFileSync(ghLog, 'utf8').length;
    say(`  -- fixIssue(ctx, { number: ${issue}, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [] })`);
    const started = Date.now();
    try {
      const outcome = await fixIssue(ctx, {
        number: issue,
        title: 't',
        createdAt: '2026-09-01T00:00:00Z',
        labels: [],
      });
      for (const line of tidy(JSON.stringify(outcome, null, 1)).split('\n')) say(`      returned ${line}`);
    } catch (error) {
      for (const line of String((error as Error).message).split('\n')) say(`      THREW ${tidy(line)}`);
    }
    say(`      took ${((Date.now() - started) / 1000).toFixed(1)} s`);
    say('  -- what the driver logged, with seconds since the call');
    for (const line of lines.flatMap((entry) => entry.split('\n'))) say(`      log: ${tidy(line)}`);
    say('  -- the coder turns that started, as each one recorded itself');
    const recorded = readFileSync(turns, 'utf8').split('\n').filter(Boolean);
    for (const line of recorded) say(`      ${tidy(line)}`);
    say(`      ${recorded.filter((line) => line.includes('started')).length} turn(s) started`);
    say('  -- every gh call the recording script received');
    const calls = readFileSync(ghLog, 'utf8').slice(ghBefore).split('\n').filter(Boolean);
    for (const line of calls.length ? calls : ['(none)']) say(`      ${tidy(line)}`);

    say('  -- after the call');
    say(`      lane directory ${existsSync(dir) ? 'EXISTS' : 'IS GONE'}: <tmp>/repo/wt/issue-${issue}`);
    if (existsSync(dir)) {
      show('lane', dir, 'rev-parse', '--abbrev-ref', 'HEAD');
      show('lane', dir, 'rev-parse', 'HEAD');
    }
    show('repo', repo, 'worktree', 'list', '--porcelain');
    show('repo', repo, 'for-each-ref', '--contains', tip, '--format=%(refname)');
    show('repo', repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/loop/', 'refs/heads/');
    say('  -- after: prune stale tracking refs, expire reflogs, collect garbage');
    show('repo', repo, 'remote', 'prune', 'origin');
    git(repo, 'reflog', 'expire', '--expire=now', '--all');
    git(repo, 'gc', '-q', '--prune=now');
    show('repo', repo, 'for-each-ref', '--contains', tip, '--format=%(refname)');
    show('repo', repo, 'cat-file', '-t', tip);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

say(`retry-path probe for #199 against ${raw(checkout, ['rev-parse', 'HEAD']).out}`);
for (const file of ['lane.ts', 'pipeline.ts', 'agent.ts'])
  say(`${file} blob ${raw(checkout, ['hash-object', `skills/fix-github-issue/lib/${file}`]).out}`);
say(`${raw(checkout, ['--version']).out}, bun ${Bun.version}`);
say(`gh resolves to ${(Bun.which('gh') ?? '(nothing)').replace(ghBin, '<gh>')}, the recording script; RETRY_BACKOFF_MS is ${RETRY_BACKOFF_MS}, waited out in full`);
say('<BASE> is the base commit, <TIP> the detached commit under test, <name:12> its first 12 characters.');

await scenario(
  'R1 an upstream refusal on a lane detached on a stale-ref-only commit: the rescue ref cannot be written (a real ref conflict)',
  21,
  'stale-tip',
  true,
);
await scenario(
  'R2 the same lane and the same refusal: the rescue ref can be written',
  22,
  'stale-tip',
  false,
);
await scenario('R3 ordinary: the same refusal on a lane detached at the base', 23, 'at-base', false);
