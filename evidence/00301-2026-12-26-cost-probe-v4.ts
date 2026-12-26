/**
 * Times one `staleAgainstBase` call, in whatever checkout this is started from, on a temporary
 * history where the base edits N source files that each import the file the lane changed.
 * `bun <this file>` from the root of a checkout. It names nothing the change adds.
 *
 * Version 2: each count is timed three ways. `no link`: the first version's history. `one link
 * nobody imports`: the repository also tracks `src/spare.ts`, a symbolic link to `feature.ts`.
 * `through a link`: every consumer imports `./alias`, a tracked symbolic link to `feature.ts`.
 *
 * Version 3: a fourth way, `a link, platforms, misses`: as `through a link`, the project declares
 * three platform extensions and two source extensions, and every consumer also carries ten imports
 * that no file answers, so each import is asked of every candidate and every platform variant.
 *
 * Version 4: a fifth way, `a link that climbs`: as `through a link`, the link's destination is
 * `sub/../feature.ts` and the repository tracks `src/sub/keep.ts`, so following the link asks
 * which paths are directories among the tracked files.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { staleAgainstBase } = await import(
  join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts')
);

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

type Mode = 'no link' | 'one link nobody imports' | 'through a link' | 'a link, platforms, misses' | 'a link that climbs';
function time(count: number, mode: Mode): void {
  const root = mkdtempSync(join(tmpdir(), 'cost-probe-'));
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  git(lane, 'config', 'user.email', 'probe@example.com');
  git(lane, 'config', 'user.name', 'probe');
  mkdirSync(join(lane, 'src'));
  writeFileSync(join(lane, 'src/feature.ts'), 'export const feature = 1;\n');
  if (mode === 'one link nobody imports') symlinkSync('feature.ts', join(lane, 'src/spare.ts'));
  const heavy = mode === 'a link, platforms, misses';
  if (mode === 'through a link' || heavy) symlinkSync('feature.ts', join(lane, 'src/alias.ts'));
  const climbs = mode === 'a link that climbs';
  if (climbs) {
    mkdirSync(join(lane, 'src/sub'));
    writeFileSync(join(lane, 'src/sub/keep.ts'), 'export const keep = 1;\n');
    symlinkSync('sub/../feature.ts', join(lane, 'src/alias.ts'));
  }
  const from = mode === 'through a link' || heavy || climbs ? './alias' : './feature';
  const misses = heavy ? Array.from({ length: 10 }, (_, at) => `import './deep/er/none${at}';\n`).join('') : '';
  for (let at = 0; at < count; at++)
    writeFileSync(join(lane, `src/c${at}.ts`), `${misses}import { feature } from '${from}';\nexport const c = feature;\n`);
  git(lane, 'add', '-A');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'development');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.email', 'probe@example.com');
  git(other, 'config', 'user.name', 'probe');
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  writeFileSync(join(lane, 'src/feature.ts'), 'export const feature = 2;\n');
  git(lane, 'commit', '-q', '-am', 'the lane');
  const proofHead = git(lane, 'rev-parse', 'HEAD');
  for (let at = 0; at < count; at++)
    writeFileSync(join(other, `src/c${at}.ts`), `${misses}import { feature } from '${from}';\nexport const c = feature + 1;\n`);
  git(other, 'commit', '-q', '-am', 'the base moves');
  git(other, 'push', '-q', 'origin', 'development');
  const ctx = {
    repoRoot: lane,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'development',
      alwaysInvalidates: [],
      releaseArtifacts: [],
      pathAliases: [],
      sourceExtensions: heavy ? ['.ts', '.tsx'] : ['.ts'],
      ...(heavy ? { platformExtensions: ['.ios', '.android', '.web'] } : {}),
    },
    log: () => {},
  };
  const base = git(lane, 'fetch', '-q', 'origin') || git(lane, 'rev-parse', 'origin/development');
  const started = performance.now();
  const answer: string[] = staleAgainstBase(ctx, lane, proofHead, base);
  const took = performance.now() - started;
  console.log(
    `${mode.padEnd(25)} the base edits ${String(count).padStart(4)} consumers: ${String(answer.length).padStart(4)} named stale, one call took ${(took / 1000).toFixed(2)} s`,
  );
  rmSync(root, { recursive: true, force: true });
}

// 2998 consumers, the link, and the file they import are 3000 files: the most one walk holds.
for (const count of [100, 1000, 2998])
  for (const mode of ['no link', 'one link nobody imports', 'through a link', 'a link, platforms, misses', 'a link that climbs'] as const)
    time(count, mode);
