// How long one walk takes over a single hostile source file: text built to make a pattern match
// retry as often as it can. The shapes whose time grows faster than the file are in scan-growth.ts,
// which bounds each walk with a time limit. Start it from the root of a checkout; it loads that checkout's
// skills/fix-github-issue/lib/staleness.ts and calls importClosure, which exists before and after
// the change, so the same file runs at either commit.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const N = 200_000;
const inputs: [string, string][] = [
  ['import( then 200,000 spaces, no close', `import(${' '.repeat(N)}`],
  ['import(/* then 200,000 stars, no close', `import(/*${'*'.repeat(N)}`],
  ['import(/* then 100,000 times "* /" with no closing pair', `import(/*${'* /'.repeat(N / 2)}`],
  ['import( then 100,000 line comments', `import(${'//x\n'.repeat(N / 2)}name)`],
  ['import( then 50,000 block comments, then a name', `import(${'/**/'.repeat(N / 4)}name)`],
  ["import(' then 200,000 letters, no closing quote", `import('${'a'.repeat(N)}`],
  ['import(` then 100,000 dollar signs, no closing tick', `import(\`${'$'.repeat(N / 2)}`],
  ['50,000 times import( with no operand after it', 'import('.repeat(N / 4)],
  ['20,000 times require( followed by a space run of 20', `require(${' '.repeat(20)}`.repeat(N / 10)],
  ['a 2 MB file of ordinary static imports', "import { a } from './a';\n".repeat(80_000)],
];

const root = mkdtempSync(join(tmpdir(), 'scan-time-225-'));
mkdirSync(join(root, 'src'));
const ctx = { project: { pathAliases: [], sourceExtensions: ['.ts'] } };
for (const [label, body] of inputs) {
  writeFileSync(join(root, 'src/index.ts'), body);
  const started = performance.now();
  lib.importClosure(ctx, root, ['src/index.ts']);
  const ms = performance.now() - started;
  const band = ms < 100 ? 'under 0.1 s' : ms < 1000 ? 'under 1 s' : ms < 10_000 ? 'under 10 s' : '10 s or more';
  console.log(`${label}\n      ${(body.length / 1000).toFixed(0)} kB walked in ${ms.toFixed(0)} ms (${band})`);
}
rmSync(root, { recursive: true, force: true });
console.log(`${inputs.length} inputs`);
