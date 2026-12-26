/**
 * How many files a chain of links counts toward the size cap of the reverse walk, in whatever
 * checkout this is started from. `bun <this file>` from the root of a checkout. It imports only
 * `skills/fix-github-issue/lib/staleness.ts` and names nothing but `staleAgainstBase`, so the same
 * file runs at several commits.
 *
 * One history per row: the base edits `src/wide.ts`, which imports K modules and `./hop01`, the
 * first of a chain of 40 tracked links (`hop01.ts` to `hop02.ts` ... `hop40.ts` to `end.ts`); none
 * of them reaches the lane's change (`src/feature.ts`). The base also edits `src/unrelated.ts`. A
 * walk under the cap names nothing; a walk past it names everything the base changed.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const staleAgainstBase: (ctx: unknown, cwd: string, since: string, base?: string) => string[] =
  lib.staleAgainstBase;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const LINKS = 40;
const wide = (count: number, value: number) =>
  `${Array.from({ length: count }, (_, at) => `import './wide/m${at}';`).join('\n')}\nimport './hop01';\nexport const wide = ${value};\n`;

function ask(count: number): void {
  const root = mkdtempSync(join(tmpdir(), 'chain-cap-probe-'));
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  git(lane, 'config', 'user.email', 'probe@example.com');
  git(lane, 'config', 'user.name', 'probe');
  mkdirSync(join(lane, 'src/wide'), { recursive: true });
  for (let at = 0; at < count; at++) writeFileSync(join(lane, `src/wide/m${at}.ts`), 'export {};\n');
  const name = (at: number) => `hop${String(at).padStart(2, '0')}.ts`;
  for (let at = 1; at <= LINKS; at++) symlinkSync(at === LINKS ? 'end.ts' : name(at + 1), join(lane, 'src', name(at)));
  writeFileSync(join(lane, 'src/end.ts'), 'export const end = 1;\n');
  writeFileSync(join(lane, 'src/feature.ts'), 'export const feature = 1;\n');
  writeFileSync(join(lane, 'src/unrelated.ts'), 'export const unrelated = 1;\n');
  writeFileSync(join(lane, 'src/wide.ts'), wide(count, 1));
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
  writeFileSync(join(other, 'src/wide.ts'), wide(count, 2));
  writeFileSync(join(other, 'src/unrelated.ts'), 'export const unrelated = 2;\n');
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
      sourceExtensions: ['.ts'],
    },
    log: () => {},
  };
  const before = JSON.stringify(staleAgainstBase(ctx, lane, proofHead));
  git(lane, 'merge', '-q', '--no-edit', 'origin/development');
  const after = JSON.stringify(staleAgainstBase(ctx, lane, proofHead));
  console.log(`K = ${count} modules beside a chain of ${LINKS} links: before the catch-up ${before}; after ${after}`);
  rmSync(root, { recursive: true, force: true });
}

for (const count of [2957, 2958, 2959, 2960, 2995, 2996, 2997, 2998]) ask(count);
