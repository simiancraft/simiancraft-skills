/**
 * Probe for issue #183: a repository that declares no platforms gets the closure it got before.
 *
 *   bun 00183-2026-12-20-own-closure-compare.ts <before-checkout> <after-checkout>
 *
 * Loads `importClosure` from each checkout's `skills/fix-github-issue/lib/staleness.ts`, and walks
 * the after-checkout's tree with both, once from every tracked source file, under that checkout's
 * own `burn-down-github-issues.config.ts` (which sets no `platformExtensions`). Read-only.
 */
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

const [beforeArg, afterArg] = process.argv.slice(2);
if (!beforeArg || !afterArg) {
  console.error('usage: bun <probe> <before-checkout> <after-checkout>');
  process.exit(2);
}
const before = resolve(beforeArg);
const after = resolve(afterArg);

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const MODULE = 'skills/fix-github-issue/lib/staleness.ts';
const old = await import(join(before, MODULE));
const next = await import(join(after, MODULE));
const { project } = (await import(join(after, 'burn-down-github-issues.config.ts'))).default;

console.log(`before: HEAD ${git(before, 'rev-parse', 'HEAD')}, ${MODULE} blob on disk ${git(before, 'hash-object', MODULE)}`);
console.log(`after:  HEAD ${git(after, 'rev-parse', 'HEAD')}, ${MODULE} blob on disk ${git(after, 'hash-object', MODULE)}`);
console.log(`tree walked: the after checkout; uncommitted changes to tracked files: ${git(after, 'status', '--porcelain', '--untracked-files=no') === '' ? 'none' : 'SOME'}`);
console.log(`config: sourceExtensions ${JSON.stringify(project.sourceExtensions)}, pathAliases ${JSON.stringify(project.pathAliases)}, platformExtensions ${JSON.stringify(project.platformExtensions) ?? '(key absent)'}`);

const entries = git(after, 'ls-files', '-z')
  .split('\0')
  .filter((file: string) => project.sourceExtensions.some((ext: string) => file.endsWith(ext)));
const digest = { before: createHash('sha256'), after: createHash('sha256') };
let differing = 0;
let reached = 0;
let largest = 0;
for (const entry of entries) {
  const was = [...old.importClosure({ project }, after, [entry])].sort().join('\n');
  const is = [...next.importClosure({ project }, after, [entry])].sort().join('\n');
  digest.before.update(`${entry}\n${was}\n\n`);
  digest.after.update(`${entry}\n${is}\n\n`);
  const size = is.split('\n').length;
  reached += size;
  largest = Math.max(largest, size);
  if (was !== is) {
    differing += 1;
    console.log(`DIFFERS: ${entry}`);
  }
}
console.log(`entry files walked: ${entries.length}`);
console.log(`modules reached, summed over entries (after): ${reached}; largest closure: ${largest}`);
console.log(`sha256 of every closure, before: ${digest.before.digest('hex')}`);
console.log(`sha256 of every closure, after:  ${digest.after.digest('hex')}`);
console.log(`entries whose closure differs: ${differing}`);
