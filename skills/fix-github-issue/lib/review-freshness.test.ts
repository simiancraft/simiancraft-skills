import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from './context.ts';
import {
  type CaughtUp,
  caughtUpSinceProof,
  provedBeneath,
  reviewFreshness,
  reviewGateEnvironment,
} from './pipeline';

const prompt = readFileSync(join(import.meta.dir, '..', 'prompts', 'review.md'), 'utf8');

const P = 'b1f671e2c26aeead49736cd985a57ed86a0e073c';
const M = 'ebe12a6c7e18ddcda3ca93a56099545750395802';
const clean: CaughtUp = { before: P, after: M, overlap: [], netChangeIntact: true };

describe('what freshness means to the reviewer', () => {
  it('is the current head when no catch-up came before the review', () => {
    expect(reviewFreshness()).toBe(
      "freshness, for you, means the proof was captured at the pull request's current head.",
    );
  });

  it('is the proved head when a clean catch-up merged the base on top of it', () => {
    const text = reviewFreshness({ provedAt: P, head: M });
    expect(text).toContain(`captured at \`${P}\`, the head the author proved`);
    expect(text).toContain(`current head \`${M}\``);
    expect(text).toContain(
      'version-only package.json bump count only where the change imports them',
    );
    expect(text).toContain('Do not ask for them to be recaptured at the merged head');
    expect(text).not.toContain("captured at the pull request's current head");
  });

  it('reaches the prompt through one placeholder, which replaced the fixed rule', () => {
    expect(prompt.split('{{FRESHNESS}}').length).toBe(2);
    expect(prompt).not.toMatch(/captured at the pull\s+request's current head/);
  });
});

describe("which environment the reviewer's own run of the check command is in", () => {
  it("is the checkout's own when no CI environment is configured, and the review says it was a local run", () => {
    const text = reviewGateEnvironment({});
    expect(text).toContain("That run is in this checkout's own environment");
    expect(text).toContain('In your review, say it was a local run');
    expect(text).not.toContain('printenv');
  });

  it("is the CI job's when one is configured: the variables by name, checked before the run, and named in the review", () => {
    const text = reviewGateEnvironment({
      ciEnvironment: { STAGE_LINK: '{"stage":"test"}', APP_REGION: 'the CI value' },
    });
    expect(text).toContain(
      "The driver has set the CI job's environment for this turn, so that run sees what CI's will; the variables are `APP_REGION`, `STAGE_LINK`.",
    );
    expect(text).toContain(
      'each of which prints nothing and exits 0 only when its variable arrived: `printenv APP_REGION >/dev/null`, `printenv STAGE_LINK >/dev/null`.',
    );
    expect(text).not.toContain('printenv APP_REGION STAGE_LINK');
    expect(text).not.toContain('{"stage":"test"}');
    expect(text).not.toContain('the CI value');
    expect(text).not.toContain('local run');
  });

  it('reports the CI environment only when every variable arrived, and otherwise the missing one and an incomplete environment', () => {
    const text = reviewGateEnvironment({ ciEnvironment: { STAGE_LINK: 's', APP_REGION: 'r' } });
    expect(text).toContain(
      'Only if every one arrived, say in your review that the check command ran with those CI variables set, by name and never by value.',
    );
    expect(text).toContain(
      "If one did not, the run was not in CI's environment: name each missing variable in `confidence`, say there that the check command ran in an incomplete CI environment, and nowhere say it ran with the CI variables set.",
    );
    // The statement that the run had CI's variables is made once, and under the condition.
    expect(text.split('ran with those CI variables set').length).toBe(2);
    expect(text.indexOf('Only if every one arrived')).toBeLessThan(
      text.indexOf('ran with those CI variables set'),
    );
  });

  it('gives one check a variable, so a missing second one fails by itself and no value is printed', () => {
    const text = reviewGateEnvironment({ ciEnvironment: { STAGE_LINK: 's', APP_REGION: 'r' } });
    const checks = [...text.matchAll(/`(printenv [^`]+)`/g)].map((match) => match[1] ?? '');
    expect(checks).toEqual(['printenv APP_REGION >/dev/null', 'printenv STAGE_LINK >/dev/null']);
    /** Each check's exit code and output in a shell holding only the given variables. */
    const run = (held: Record<string, string>) =>
      checks.map((check) => {
        const { exitCode, stdout, stderr } = Bun.spawnSync(['sh', '-c', check], {
          env: { PATH: process.env.PATH ?? '', ...held },
        });
        return { exitCode, output: `${stdout}${stderr}` };
      });
    const value = 'a value that must not be printed';
    expect(run({ APP_REGION: value, STAGE_LINK: value })).toEqual([
      { exitCode: 0, output: '' },
      { exitCode: 0, output: '' },
    ]);
    expect(run({ APP_REGION: value })).toEqual([
      { exitCode: 0, output: '' },
      { exitCode: 1, output: '' },
    ]);
    expect(run({ STAGE_LINK: value })).toEqual([
      { exitCode: 1, output: '' },
      { exitCode: 0, output: '' },
    ]);
    // A variable set to the empty string arrived.
    expect(run({ APP_REGION: '', STAGE_LINK: '' }).map((check) => check.exitCode)).toEqual([0, 0]);
  });

  it('reaches the prompt through one placeholder, beside the instruction to run the check command', () => {
    expect(prompt.split('{{GATE_ENVIRONMENT}}').length).toBe(2);
    expect(prompt).toMatch(/Run `\{\{CHECK_COMMAND\}\}`[^\n]*\n[^\n]*\{\{GATE_ENVIRONMENT\}\}/);
  });
});

describe('which head a review may judge receipts against', () => {
  it('is the proved head when a clean catch-up started from the head this run watched a prover finish on', () => {
    expect(provedBeneath(clean, P)).toEqual({ provedAt: P, head: M });
  });

  it('is only the current head when no catch-up came first', () => {
    expect(provedBeneath(null, P)).toBeUndefined();
  });

  it('is only the current head when no proved head came with the work', () => {
    expect(provedBeneath(clean, undefined)).toBeUndefined();
  });

  it('is only the current head when the lane moved past what was proved before the catch-up', () => {
    expect(
      provedBeneath({ ...clean, before: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, P),
    ).toBeUndefined();
  });

  it('keeps nothing when the catch-up reached what the proof covers', () => {
    expect(provedBeneath({ ...clean, overlap: ['src/shared.ts'] }, P)).toBeUndefined();
  });

  it("keeps nothing when the catch-up changed the branch's own patch id", () => {
    expect(provedBeneath({ ...clean, netChangeIntact: false }, P)).toBeUndefined();
  });
});

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** Every temporary directory a test made, removed once it finishes. */
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A bare remote, a lane whose branch edits `src/feature.ts` (which imports `src/shared.ts`) and was
 * proved at `proved`, and a clone that lands upstream. `catchUp` is the dead run's: the base merged
 * into the lane on top of the proved head. `sibling` commits beside the base, from the commit the
 * lane forked at, and `landSibling` merges that into the base; `mergeIn` brings one commit into the
 * lane, as no catch-up of the pipeline's does.
 */
function resumedLane() {
  const root = mkdtempSync(join(tmpdir(), 'resumed-proof-'));
  made.push(root);
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, lane);
  const identify = (dir: string) => {
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'user.name', 'test');
    git(dir, 'config', 'commit.gpgsign', 'false');
  };
  identify(lane);
  mkdirSync(join(lane, 'src'));
  writeFileSync(join(lane, 'src/shared.ts'), 'export const shared = 1;\n');
  writeFileSync(
    join(lane, 'src/feature.ts'),
    "import { shared } from './shared';\nexport const feature = shared;\n",
  );
  writeFileSync(join(lane, 'src/unrelated.ts'), 'export const unrelated = 1;\n');
  writeFileSync(join(lane, 'bun.lock'), 'lock 1\n');
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'clone', '-q', remote, other);
  identify(other);
  const fork = git(lane, 'rev-parse', 'HEAD');
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  writeFileSync(
    join(lane, 'src/feature.ts'),
    "import { shared } from './shared';\nexport const feature = shared + 1;\n",
  );
  git(lane, 'commit', '-q', '-am', 'fix the feature');
  const ctx = {
    repoRoot: lane,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'main',
      alwaysInvalidates: ['bun.lock'],
      releaseArtifacts: [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
    },
    log: () => {},
  } as unknown as Context;
  return {
    ctx,
    lane,
    proved: git(lane, 'rev-parse', 'HEAD'),
    land(file: string, body: string | null): string {
      if (body === null) git(other, 'rm', '-q', file);
      else writeFileSync(join(other, file), body);
      if (body !== null) git(other, 'add', file);
      git(other, 'commit', '-q', '-m', `land ${file}`);
      git(other, 'push', '-q', 'origin', 'main');
      return git(other, 'rev-parse', 'HEAD');
    },
    sibling(file: string, body: string): string {
      git(other, 'switch', '-q', '-c', 'sibling', fork);
      writeFileSync(join(other, file), body);
      git(other, 'commit', '-q', '-am', `change ${file} beside the base`);
      git(other, 'push', '-q', 'origin', 'sibling');
      git(other, 'switch', '-q', 'main');
      return git(other, 'rev-parse', 'sibling');
    },
    landSibling(): string {
      // The sibling goes in as the merge's first parent: in that order git was seen to measure a
      // three-dot diff against a lane holding both from the sibling, where the base changed nothing.
      git(other, 'switch', '-q', 'sibling');
      git(other, 'merge', '-q', '--no-edit', 'main');
      git(other, 'switch', '-q', 'main');
      git(other, 'merge', '-q', '--ff-only', 'sibling');
      git(other, 'push', '-q', 'origin', 'main');
      return git(other, 'rev-parse', 'HEAD');
    },
    mergeIn(sha: string): string {
      git(lane, 'fetch', '-q', 'origin');
      git(lane, 'merge', '-q', '--no-edit', sha);
      return git(lane, 'rev-parse', 'HEAD');
    },
    catchUp(): string {
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'merge', '-q', '--no-edit', 'origin/main');
      return git(lane, 'rev-parse', 'HEAD');
    },
  };
}

describe("what a resumed lane's recorded proof is worth at the head it holds", () => {
  it('is untouched when the lane still sits at the proved head', () => {
    const { ctx, lane, proved } = resumedLane();
    expect(caughtUpSinceProof(ctx, lane, proved)).toBeNull();
  });

  it('stands at the proved head when the dead run only merged in a base that reached nothing it covers', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('src/unrelated.ts', 'export const unrelated = 2;\n');
    const merged = catchUp();
    const since = caughtUpSinceProof(ctx, lane, proved);
    expect(since).toEqual({ before: proved, after: merged, overlap: [], netChangeIntact: true });
    expect(provedBeneath(since as CaughtUp, proved)).toEqual({ provedAt: proved, head: merged });
  });

  it('stands across two clean catch-ups in a row', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('src/unrelated.ts', 'export const unrelated = 2;\n');
    catchUp();
    land('src/unrelated.ts', 'export const unrelated = 3;\n');
    const merged = catchUp();
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      before: proved,
      after: merged,
      overlap: [],
      netChangeIntact: true,
    });
  });

  it('judges only the base the lane already holds: what has landed since is the next catch-up to judge', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('src/unrelated.ts', 'export const unrelated = 2;\n');
    const merged = catchUp();
    land('src/shared.ts', 'export const shared = 2;\n');
    land('src/unrelated.ts', null);
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      before: proved,
      after: merged,
      overlap: [],
      netChangeIntact: true,
    });
  });

  it('is reacquired when the merged base reached a module the change imports', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('src/shared.ts', 'export const shared = 2;\n');
    catchUp();
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('reached what the proof covers (src/shared.ts)'),
    });
  });

  it('is reacquired when the merged base moved a global invalidator', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('bun.lock', 'lock 2\n');
    catchUp();
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('reached what the proof covers (bun.lock)'),
    });
  });

  it('is reacquired when the merged base removed a file, which the merged tree cannot place', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('src/unrelated.ts', null);
    catchUp();
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('removed files (src/unrelated.ts)'),
    });
  });

  it('is reacquired when a commit since the proved head is not a merge at all', () => {
    const { ctx, lane, proved } = resumedLane();
    writeFileSync(join(lane, 'src/feature.ts'), 'export const feature = 3;\n');
    git(lane, 'commit', '-q', '-am', 'revise the feature');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('is not a merge of main into it'),
    });
  });

  it('is reacquired when an ordinary commit changed only the spacing inside a string, which a patch id cannot see', () => {
    const { ctx, lane } = resumedLane();
    const feature = (value: string) =>
      writeFileSync(
        join(lane, 'src/feature.ts'),
        `import { shared } from './shared';\nexport const feature = shared + ${value};\n`,
      );
    feature('"a b"');
    git(lane, 'commit', '-q', '-am', 'join with a spaced string');
    const proved = git(lane, 'rev-parse', 'HEAD');
    feature('"ab"');
    git(lane, 'commit', '-q', '-am', 'close the string up');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('is not a merge of main into it'),
    });
  });

  it('is reacquired when a merge of the base carries an edit of its own', () => {
    const { ctx, lane, proved, land } = resumedLane();
    land('src/unrelated.ts', 'export const unrelated = 2;\n');
    git(lane, 'fetch', '-q', 'origin', 'main');
    git(lane, 'merge', '-q', '--no-commit', 'origin/main');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { shared } from './shared';\nexport const feature = shared+1;\n",
    );
    git(lane, 'commit', '-q', '-a', '--no-edit');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('carries edits of its own'),
    });
  });

  it('is reacquired when what was merged in is not the base', () => {
    const { ctx, lane, proved } = resumedLane();
    git(lane, 'switch', '-q', '-c', 'side', 'main');
    writeFileSync(join(lane, 'src/side.ts'), 'export const side = 1;\n');
    git(lane, 'add', '.');
    git(lane, 'commit', '-q', '-m', 'a side branch');
    git(lane, 'switch', '-q', 'fix/feature-12');
    git(lane, 'merge', '-q', '--no-edit', 'side');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('which origin/main does not contain'),
    });
  });

  it('is reacquired when the proved head was merged in from the side, not built on', () => {
    const { ctx, lane, proved } = resumedLane();
    git(lane, 'reset', '-q', '--hard', 'main');
    git(lane, 'merge', '-q', '--no-ff', '--no-edit', proved);
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining("is not on the lane's own line of commits"),
    });
  });

  it("is reacquired when a clean merge of the base changed the branch's own patch id", () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land(
      'src/feature.ts',
      "// one\n// two\n// three\n// four\nimport { shared } from './shared';\nexport const feature = shared;\n",
    );
    catchUp();
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('changed what the branch contributes'),
    });
  });

  it('is reacquired when one catch-up reached a module the change imports and a later one put it back', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('src/shared.ts', 'export const shared = 2;\n');
    catchUp();
    land('src/shared.ts', 'export const shared = 1;\n');
    catchUp();
    expect(git(lane, 'diff', '--name-only', `${proved}...origin/main`)).toBe('');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('reached what the proof covers (src/shared.ts)'),
    });
  });

  it('is reacquired when the lane holds two commits of the base merged in apart, and the one git picks hides a covered change put back', () => {
    const { ctx, lane, proved, land, catchUp, sibling, landSibling, mergeIn } = resumedLane();
    land('src/shared.ts', 'export const shared = 2;\n');
    catchUp();
    const putBack = land('src/shared.ts', 'export const shared = 1;\n');
    catchUp();
    const beside = sibling('src/unrelated.ts', 'export const unrelated = 2;\n');
    mergeIn(beside);
    landSibling();
    git(lane, 'fetch', '-q', 'origin', 'main');
    // Neither contains the other, so the lane and the base have two best common ancestors. Measured
    // from the sibling, every catch-up brought in only the unrelated file.
    expect(git(lane, 'merge-base', '--all', 'HEAD', 'origin/main').split('\n').sort()).toEqual(
      [putBack, beside].sort(),
    );
    for (const start of [proved, 'HEAD~2', 'HEAD~1'])
      expect(git(lane, 'diff', '--name-only', `${start}...${beside}`)).toBe('src/unrelated.ts');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining(
        `holds 2 commits of main with none containing another (${[putBack, beside]
          .map((sha) => sha.slice(0, 12))
          .sort()
          .join(', ')})`,
      ),
    });
  });

  it('is reacquired when a head a catch-up started from held two commits of the base apart, though the lane holds one now', () => {
    const { ctx, lane, proved, land, sibling, landSibling, mergeIn } = resumedLane();
    const reached = land('src/shared.ts', 'export const shared = 2;\n');
    const putBack = land('src/shared.ts', 'export const shared = 1;\n');
    const beside = sibling('src/unrelated.ts', 'export const unrelated = 2;\n');
    const joined = landSibling();
    mergeIn(beside);
    mergeIn(reached);
    const apart = mergeIn(putBack);
    mergeIn(joined);
    expect(git(lane, 'merge-base', '--all', 'HEAD', 'origin/main')).toBe(joined);
    expect(git(lane, 'merge-base', '--all', apart, 'origin/main').split('\n').sort()).toEqual(
      [putBack, beside].sort(),
    );
    // Measured from the sibling, the base the lane holds now changed nothing at all.
    expect(git(lane, 'diff', '--name-only', beside, joined)).toBe('');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining(
        `the lane at ${apart.slice(0, 12)} holds 2 commits of main with none containing another`,
      ),
    });
  });

  it('is reacquired when one catch-up added a file and a later one removed it', () => {
    const { ctx, lane, proved, land, catchUp } = resumedLane();
    land('src/extra.ts', 'export const extra = 1;\n');
    catchUp();
    land('src/extra.ts', null);
    catchUp();
    expect(git(lane, 'diff', '--name-only', `${proved}...origin/main`)).toBe('');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('removed files (src/extra.ts)'),
    });
  });

  it('is reacquired when the recorded head is not beneath the head the lane holds', () => {
    const { ctx, lane, proved } = resumedLane();
    git(lane, 'commit', '-q', '--amend', '-m', 'the same fix, another commit');
    expect(caughtUpSinceProof(ctx, lane, proved)).toEqual({
      reprove: expect.stringContaining('is not beneath the head the lane holds'),
    });
    expect(caughtUpSinceProof(ctx, lane, 'f'.repeat(40))).toEqual({
      reprove: expect.stringContaining('is not beneath the head the lane holds'),
    });
  });

  it('is reacquired when no head was recorded, and never hands git anything but a full object name', () => {
    const { ctx, lane, proved } = resumedLane();
    for (const recorded of [undefined, '', proved.slice(0, 12), 'HEAD', '--output=/tmp/x', 7])
      expect(caughtUpSinceProof(ctx, lane, recorded as string | undefined)).toEqual({
        reprove: 'its lane records no head the proof was captured at',
      });
  });
});
