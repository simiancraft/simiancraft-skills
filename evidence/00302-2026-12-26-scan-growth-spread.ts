// How the time of one walk grows with the size of one source file, for text built around three dots
// and the word import (the loader pattern of 1052cc1 looks behind the word for them). Each walk runs in a child process with a 20 second limit, so a walk
// that does not end is reported and the run goes on. Start it from the root of a checkout; the
// child loads that checkout's skills/fix-github-issue/lib/staleness.ts and calls importClosure,
// which exists before and after the change, so the same file runs at either commit.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LIMIT_S = 20;
const root = mkdtempSync(join(tmpdir(), 'scan-growth-225-'));
mkdirSync(join(root, 'src'));
const child = join(root, 'walk.ts');
writeFileSync(
  child,
  `const lib = await import(${JSON.stringify(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'))});
const started = performance.now();
lib.importClosure({ project: { pathAliases: [], sourceExtensions: ['.ts'] } }, ${JSON.stringify(root)}, ['src/index.ts']);
console.log((performance.now() - started).toFixed(0));
`,
);

function time(body: string): string {
  writeFileSync(join(root, 'src/index.ts'), body);
  const run = Bun.spawnSync(['timeout', '-s', 'KILL', String(LIMIT_S), 'bun', child], { stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) return `did not end in ${LIMIT_S} s (stopped)`;
  return `${run.stdout.toString().trim()} ms`;
}

const shapes: [string, (n: number) => string, number[]][] = [
  ['n dots and nothing else', (n) => '.'.repeat(n), [100000, 400000, 800000]],
  ['n dots, then "import(name)"', (n) => `${'.'.repeat(n)}import(name)`, [100000, 400000, 800000]],
  ['n times "...import" with no parenthesis', (n) => '...import'.repeat(n), [11112, 44445, 88889]],
  ['n times ".import" with no parenthesis (a property)', (n) => '.import'.repeat(n), [14286, 57143, 114286]],
  ['valid text: n lines of "const m = { ...import(name) };"', (n) => 'const m = { ...import(name) };\n'.repeat(n), [1000, 10000, 40000]],
  ['valid text: n lines of "const m = [...import(/* chunk (a) */ name)];"', (n) => 'const m = [...import(/* chunk (a) */ name)];\n'.repeat(n), [1000, 10000, 40000]],
  ['valid text: n lines of "const m = store.import(name);" (a property)', (n) => 'const m = store.import(name);\n'.repeat(n), [1000, 10000, 40000]],
  ['n times "...import(/*" with no closing "*/" anywhere', (n) => '...import(/*'.repeat(n), [1000, 8334, 16667, 33334]],
  ['n times "import(/*" with no closing "*/" anywhere (the shape of the earlier script, beside it)', (n) => 'import(/*'.repeat(n), [1000, 11112, 22223, 44445]],
  ['n times ".import(/*" with no closing "*/" anywhere (a property)', (n) => '.import(/*'.repeat(n), [1000, 10000, 20000, 40000]],
];

for (const [label, make, sizes] of shapes) {
  console.log(label);
  for (const n of sizes) {
    const body = make(n);
    console.log(`      n=${String(n).padStart(5)}  ${String(body.length).padStart(6)} characters  ${time(body)}`);
  }
}
rmSync(root, { recursive: true, force: true });
