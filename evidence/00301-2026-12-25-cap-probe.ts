/**
 * Asks `staleAgainstBase`, in whatever checkout this is started from, on either side of the size
 * cap of each of its two walks. `bun <this file>` from the root of a checkout. It imports only
 * `skills/fix-github-issue/lib/staleness.ts` and names nothing but `staleAgainstBase` and
 * `CLOSURE_CAP`, so the same file runs at several commits.
 *
 * forward(K): the lane edits `src/feature.ts`, which imports K modules; the base edits an unrelated
 * file. The closure of the change is the K modules and the change itself.
 * reverse(K): the base edits `src/wide.ts`, which imports K modules, none of which reaches the
 * lane's change. A walk from it visits the K modules and the file itself.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const staleAgainstBase: (ctx: unknown, cwd: string, since: string, base?: string) => string[] =
  lib.staleAgainstBase;
const CAP: number = lib.CLOSURE_CAP;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const imports = (count: number, from: string) =>
  Array.from({ length: count }, (_, at) => `import '${from}/m${at}';`).join('\n');

function ask(direction: 'forward' | 'reverse', count: number): void {
  const root = mkdtempSync(join(tmpdir(), 'cap-probe-'));
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  git(lane, 'config', 'user.email', 'probe@example.com');
  git(lane, 'config', 'user.name', 'probe');
  mkdirSync(join(lane, 'src/wide'), { recursive: true });
  for (let at = 0; at < count; at++) writeFileSync(join(lane, `src/wide/m${at}.ts`), 'export {};\n');
  const feature = direction === 'forward' ? `${imports(count, './wide')}\n` : '';
  writeFileSync(join(lane, 'src/feature.ts'), `${feature}export const feature = 1;\n`);
  writeFileSync(join(lane, 'src/unrelated.ts'), 'export const unrelated = 1;\n');
  writeFileSync(join(lane, 'src/wide.ts'), `${imports(count, './wide')}\nexport const wide = 1;\n`);
  git(lane, 'add', '-A');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'development');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.email', 'probe@example.com');
  git(other, 'config', 'user.name', 'probe');
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  writeFileSync(join(lane, 'src/feature.ts'), `${feature}export const feature = 2;\n`);
  git(lane, 'commit', '-q', '-am', 'the lane');
  const proofHead = git(lane, 'rev-parse', 'HEAD');
  if (direction === 'forward') {
    writeFileSync(join(other, 'src/unrelated.ts'), 'export const unrelated = 2;\n');
  } else {
    writeFileSync(join(other, 'src/wide.ts'), `${imports(count, './wide')}\nexport const wide = 2;\n`);
  }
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
  const what =
    direction === 'forward'
      ? `forward: the change and the ${count} modules it imports (${count + 1} files in the closure); the base edits an unrelated file`
      : `reverse: the base edits a file that imports ${count} modules (${count + 1} files walked), none reaching the change`;
  console.log(what);
  console.log(`  before the catch-up: ${before}`);
  console.log(`  after the catch-up:  ${after}`);
  rmSync(root, { recursive: true, force: true });
}

console.log(`CLOSURE_CAP: ${CAP}`);
for (const direction of ['forward', 'reverse'] as const) {
  for (const count of [CAP - 2, CAP - 1, CAP, CAP + 1]) ask(direction, count);
}
