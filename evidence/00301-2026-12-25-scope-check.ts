/**
 * What a change to `skills/fix-github-issue/lib/staleness.ts` touched, read from git alone:
 * `bun <this file> <base commit> <head commit>` from any checkout of the repository.
 * Prints the files the range changed, whether named neighbours are the same blobs, and, for each
 * top-level declaration of `staleness.ts`, whether its text is the same at both commits.
 */
import { createHash } from 'node:crypto';

const [base, head] = process.argv.slice(2);
if (!base || !head) throw new Error('usage: bun scope-check.ts <base> <head>');
function git(...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString();
}
const FILE = 'skills/fix-github-issue/lib/staleness.ts';

console.log(`base ${git('rev-parse', base).trim()}`);
console.log(`head ${git('rev-parse', head).trim()}`);
console.log(`commits in the range: ${git('rev-list', '--count', `${base}..${head}`).trim()}`);
console.log('');
console.log('files changed (added lines, removed lines, path):');
console.log(git('diff', '--numstat', '--no-renames', base, head).trimEnd());
console.log('');
for (const file of [
  'skills/fix-github-issue/lib/pipeline.ts',
  'skills/fix-github-issue/lib/lane.ts',
  'skills/fix-github-issue/lib/shell.ts',
  'skills/fix-github-issue/lib/config.ts',
  'burn-down-github-issues.config.ts',
  '.github/workflows/ci.yml',
  'package.json',
]) {
  const was = git('rev-parse', `${base}:${file}`).trim();
  const now = git('rev-parse', `${head}:${file}`).trim();
  console.log(`${was === now ? 'same blob   ' : 'DIFFERENT   '} ${file}`);
}
console.log('');

/** Each top-level declaration with the comment above it, keyed by its name. */
function declarations(text: string): Map<string, string> {
  const found = new Map<string, string>();
  const lines = text.split('\n');
  let name: string | null = null;
  let block: string[] = [];
  let pending: string[] = [];
  const close = () => {
    if (name) found.set(name, block.join('\n').trimEnd());
  };
  for (const line of lines) {
    const start = /^(?:export )?(?:function|const) ([A-Za-z_]+)/.exec(line);
    if (start) {
      close();
      name = start[1];
      block = [...pending, line];
      pending = [];
    } else if (/^(\/\*\*|\/\/| \*)/.test(line) && name !== null && /^(\/\*\*|\/\/)/.test(line)) {
      // A comment that opens at column 0 belongs to the declaration below it.
      pending = [line];
    } else if (pending.length > 0 && /^ \*/.test(line)) {
      pending.push(line);
    } else {
      if (pending.length > 0) {
        block.push(...pending);
        pending = [];
      }
      block.push(line);
    }
  }
  close();
  return found;
}
const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const was = declarations(git('show', `${base}:${FILE}`));
const now = declarations(git('show', `${head}:${FILE}`));
console.log(`top-level declarations of ${FILE}, with the comment above each:`);
for (const [name, text] of now) {
  const before = was.get(name);
  const verdict = before === undefined ? 'new       ' : before === text ? 'same text ' : 'CHANGED   ';
  console.log(`${verdict} ${name}  ${before === undefined ? '-'.repeat(12) : sha(before)} ${sha(text)}`);
}
for (const name of was.keys()) if (!now.has(name)) console.log(`REMOVED    ${name}`);
