/**
 * Caller-level probe for simiancraft/simiancraft-skills#199.
 *
 * Usage: bun <this file> <checkout>
 *
 * Second revision: `keepDetachedTip` is injected from the checkout's lane.ts when that checkout
 * exports one (a checkout that predates it never references it), and scenarios C4 to C9 are new.
 * Third revision: C3 catches a throw from `resetLane` and prints it, then goes on to `retireLane`,
 * so the script still runs to the end on a checkout whose `resetLane` throws. Nothing else changed.
 * The probe asserts nothing and prints a transcript, so the same file runs on any commit.
 *
 * Runs the real `redriveIssue`, `recordThrow`, `retireLane`, and `preserveLaneWork` (their source text
 * from <checkout>/skills/fix-github-issue/lib/pipeline.ts, evaluated in memory the way that
 * repository's own pressure.test.ts does) over the real `worktreeAtPullRequest`, `removeWorktree`,
 * `removePrimaryLane`, `keepsOut`, `dirtyPaths`, and `sh`, against real git repositories in a
 * temporary directory. Only the tracker, claim, and agent edges are stubbed: the claim is granted,
 * the failure is recorded on the tracker without error, and no worker runs.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');
const lib = join(checkout, 'skills/fix-github-issue/lib');
const laneModule = await import(join(lib, 'lane.ts'));
const { sh } = await import(join(lib, 'shell.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { topLevelFunction } = await import(join(checkout, 'test/source-shape.ts'));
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

function loadPipeline(deps: Record<string, unknown>, names: string[]) {
  const source = readFileSync(join(lib, 'pipeline.ts'), 'utf8');
  const parts = names.map((name) => {
    const match = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm').exec(source);
    if (!match) throw new Error(`missing ${name}`);
    return topLevelFunction(source, match[0]).replace(/^export /, '');
  });
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(parts.join('\n'));
  return new Function(...Object.keys(deps), `${js}\nreturn {${names.join(',')}};`)(
    ...Object.values(deps),
  );
}

type Mode =
  | 'redrive'
  | 'reset'
  | 'retire-primary'
  | 'retire-then-recover'
  | 'redrive-then-recover'
  | 'retire-at-moved-base'
  | 'retire-at-moved-base-offline'
  | 'redrive-at-base';

async function scenario(
  title: string,
  issue: number,
  refuseRescue: boolean,
  mode: Mode = 'redrive',
): Promise<void> {
  say(`\n=== ${title}`);
  const scratch = mkdtempSync(join(tmpdir(), 'probe-199-caller-'));
  const names = new Map<string, string>();
  const tidy = (text: string) => {
    let out = text.replaceAll(scratch, '<tmp>');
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

    // The lane: detached at the base, one commit, pushed to a branch a second clone then deletes.
    const dir = join(repo, 'wt', `issue-${issue}`);
    mkdirSync(join(repo, 'wt'), { recursive: true });
    git(repo, 'worktree', 'add', '-q', '--detach', dir, 'origin/main');
    const atBase = mode === 'redrive-at-base' || mode.startsWith('retire-at-moved-base');
    const second = join(scratch, 'second');
    git(scratch, 'clone', '-q', origin, second);
    if (mode.startsWith('retire-at-moved-base')) {
      // The remote base moves on; the lane is recut at it, and the local base branch stays behind.
      writeFileSync(join(second, 'b.txt'), 'two\n');
      git(second, 'add', '.');
      git(second, 'commit', '-q', '-m', 'two');
      git(second, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
      git(repo, 'fetch', '-q', 'origin');
      git(dir, 'checkout', '-q', '--detach', 'origin/main');
    }
    if (!atBase) {
      writeFileSync(join(dir, 'detached.txt'), 'work\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'detached work');
    }
    const tip = git(dir, 'rev-parse', 'HEAD');
    if (!names.has(tip)) names.set(tip, atBase ? 'MOVED_BASE' : 'TIP');
    if (!atBase) {
      git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/gone');
      git(second, 'push', '-q', 'origin', '--delete', 'gone');
    }
    rmSync(second, { recursive: true, force: true });
    const branch = `fix/x-${issue}`;
    git(repo, 'push', '-q', 'origin', `origin/main:refs/heads/${branch}`);
    if (refuseRescue)
      git(repo, 'update-ref', `refs/loop/rescued/issue-${issue}`, git(repo, 'rev-parse', 'origin/main'));

    if (mode === 'retire-at-moved-base-offline') {
      say('  -- the remote URL is pointed at a path that does not exist');
      git(repo, 'remote', 'set-url', 'origin', join(scratch, 'unreachable.git'));
    }
    say('  -- before the call');
    show('lane', dir, 'rev-parse', '--abbrev-ref', 'HEAD');
    show('lane', dir, 'rev-list', '--count', 'HEAD', '--not', '--remotes');
    show('repo', repo, 'for-each-ref', '--contains', tip, '--format=%(refname)');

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
      seats: { worker: { engine: 'fixture', model: 'unused' }, reviewer: { engine: 'fixture2' } },
      repoRoot: repo,
      invokeRoot: repo,
      promptsDirs: [join(lib, '..', 'prompts')],
      dryRun: false,
      runDir: join(scratch, 'runs'),
      botLogin: 'loop-bot',
      io: new FakeTracker('loop-bot', [fakeIssue(issue)]),
      log: (line: string) => lines.push(line),
      step: () => {},
    });

    const stubbed: string[] = [];
    const note =
      (name: string, result: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) => {
        stubbed.push(name);
        return result(...args);
      };
    const api = loadPipeline(
      {
        // Real, from the checkout under test.
        worktreeAtPullRequest: laneModule.worktreeAtPullRequest,
        removeWorktree: laneModule.removeWorktree,
        removePrimaryLane: laneModule.removePrimaryLane,
        keepsOut: laneModule.keepsOut,
        dirtyPaths: laneModule.dirtyPaths,
        inFlight: laneModule.inFlight,
        keepDetachedTip: laneModule.keepDetachedTip,
        sh,
        existsSync,
        resolve,
        // Stubbed: the tracker, the claim, and the agents.
        DEFAULT_MAX_POINTS: 2,
        ceilingFor: (_l: unknown, _p: unknown, c: number) => c,
        labelPoints: () => null,
        assertDistinctMakers: () => {},
        pipelineSeat: (c: { seats: Record<string, unknown> }, role: string) => c.seats[role],
        trackerIo: () => ctx.io,
        liveGate: () => ({ ok: true }),
        claim: async () => ({ release: () => {} }),
        keepClaimed: () => () => {},
        killAgentsOn: () => 0,
        lastLane: new Map<string, string>(),
        laneKeyOf: (_c: unknown, n: number) => `o/probe#${n}`,
        LeaseLostError: class extends Error {},
        leaseLost: () => false,
        RunStopping: class extends Error {},
        isStopping: () => false,
        openPullFor: () => 7,
        isDraft: () => true,
        phaseOfLane: () => 'work',
        mutate: note('mutate', () => {}),
        catchUp: note('catchUp', async () => null),
        move: note('move', () => {}),
        runWorker: note('runWorker', async () => ({ verdict: 'failed', reason: 'the stub worker does nothing' })),
        settleTerminalVerdict: note('settleTerminalVerdict', async () => null),
        reviewAndLand: note('reviewAndLand', async () => ({ outcome: 'failed', reason: 'stub' })),
        deadLetter: note('deadLetter', (_c, _i, phase, reason) => ({ outcome: 'dlq', reason: `[${phase}] ${reason}` })),
        countFailure: note('countFailure', (_c, _i, reason) => ({ outcome: 'failed', reason })),
      },
      ['redriveIssue', 'recordThrow', 'retireLane', 'preserveLaneWork'],
    );

    const started = Date.now();
    const blocker = `refs/loop/rescued/issue-${issue}`;
    const flush = () => {
      for (const line of lines.splice(0).flatMap((entry) => entry.split('\n')))
        say(`      log: ${tidy(line)}`);
    };
    const redrive = async () => {
      say(`  -- redriveIssue(ctx, #${issue}, { number: 7, branch: '${branch}' }, 'an objection')`);
      try {
        const outcome = await api.redriveIssue(
          ctx,
          { number: issue, title: 'probe', labels: [] },
          { number: 7, branch },
          'an objection',
        );
        for (const line of tidy(JSON.stringify(outcome, null, 1)).split('\n'))
          say(`      returned ${line}`);
      } catch (error) {
        for (const line of String((error as Error).message).split('\n'))
          say(`      THREW ${tidy(line)}`);
      }
      flush();
    };
    const retire = (siblings: boolean) => {
      say(`  -- retireLane(ctx, ${issue}, say${siblings ? '' : ', false'})${siblings ? '' : ', as reconcile calls it'}`);
      const removed = api.retireLane(ctx, issue, (message: string) => lines.push(`say: ${message}`), siblings);
      say(`      retireLane returned ${removed}`);
      flush();
    };
    const between = () => {
      say(`      lane directory ${existsSync(dir) ? 'EXISTS' : 'IS GONE'}: <tmp>/repo/wt/issue-${issue}`);
      if (existsSync(dir)) show('lane', dir, 'rev-parse', '--abbrev-ref', 'HEAD');
      if (existsSync(dir)) show('lane', dir, 'rev-parse', 'HEAD');
      show('repo', repo, 'for-each-ref', '--contains', tip, '--format=%(refname)');
      say(`  -- the conflicting ref ${blocker} is deleted, so a rescue ref can be written again`);
      git(repo, 'update-ref', '-d', blocker);
    };
    if (mode === 'redrive' || mode === 'redrive-at-base') await redrive();
    else if (mode === 'redrive-then-recover') {
      await redrive();
      between();
      await redrive();
    } else if (mode === 'retire-then-recover') {
      retire(false);
      between();
      retire(false);
    } else if (mode === 'reset') {
      // Not the driver's exact sequence: between these two calls the driver runs a coder in the lane.
      say(`  -- resetLane(ctx, ${issue}, lane), then retireLane(ctx, ${issue}, say) as the driver's cleanup calls it`);
      try {
        laneModule.resetLane(ctx, issue, dir);
        say('      resetLane returned');
      } catch (error) {
        for (const line of String((error as Error).message).split('\n'))
          say(`      resetLane THREW ${tidy(line)}`);
      }
      flush();
      show('lane', dir, 'rev-parse', 'HEAD');
      retire(true);
    } else retire(false);
    say(`      took ${((Date.now() - started) / 1000).toFixed(1)} s`);
    say(`      stubs reached, in order: ${stubbed.join(', ') || '(none)'}`);
    for (const line of lines.flatMap((entry) => entry.split('\n'))) say(`      log: ${tidy(line)}`);

    say('  -- after the call');
    say(`      lane directory ${existsSync(dir) ? 'EXISTS' : 'IS GONE'}: <tmp>/repo/wt/issue-${issue}`);
    if (existsSync(dir)) show('lane', dir, 'rev-parse', '--abbrev-ref', 'HEAD');
    show('repo', repo, 'worktree', 'list', '--porcelain');
    show('repo', repo, 'for-each-ref', '--contains', tip, '--format=%(refname)');
    show('repo', repo, 'for-each-ref', '--format=%(refname)', 'refs/loop/');
    if (mode === 'retire-at-moved-base-offline') git(repo, 'remote', 'set-url', 'origin', origin);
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

say(`caller-level probe for #199 against ${raw(checkout, ['rev-parse', 'HEAD']).out}`);
say(`lane.ts blob ${raw(checkout, ['hash-object', 'skills/fix-github-issue/lib/lane.ts']).out}`);
say(`pipeline.ts blob ${raw(checkout, ['hash-object', 'skills/fix-github-issue/lib/pipeline.ts']).out}`);
say(`${raw(checkout, ['--version']).out}, bun ${Bun.version}`);
say('<BASE> is the base commit, <TIP> the detached commit under test, <MOVED_BASE> a later base commit the local base branch does not have, <name:12> its first 12 characters.');

await scenario('C1 redrive through its caller: the rescue ref can be written', 11, false);
await scenario('C2 redrive through its caller: the rescue ref cannot be written (a real ref conflict)', 12, true);
await scenario('C3 reset, then the lane is retired: the rescue ref cannot be written (a real ref conflict)', 13, true, 'reset');
await scenario('C4 retirement as reconcile calls it: the rescue ref can be written', 14, false, 'retire-primary');
await scenario('C5 retirement as reconcile calls it: the rescue ref cannot be written, then can', 15, true, 'retire-then-recover');
await scenario('C6 redrive through its caller twice: the rescue ref cannot be written, then can', 16, true, 'redrive-then-recover');
await scenario('C7 ordinary: redrive through its caller of a lane detached at the base', 17, false, 'redrive-at-base');
await scenario('C8 ordinary: retirement of a lane detached at a base the local base branch is behind', 18, false, 'retire-at-moved-base');
await scenario('C9 the same retirement with the remote unreachable, so the base cannot be fetched', 19, false, 'retire-at-moved-base-offline');
