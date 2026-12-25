// How the time of one walk grows with the size of one source file, for three shapes of text after
// a load call's parenthesis. Each walk runs in a child process with a 20 second limit, so a walk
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
  [
    'a line comment of n slashes between the parenthesis and the operand:  import(\\n  //////...\\n  name)',
    (n) => `const load = (name: string) => import(\n  ${'/'.repeat(n)}\n  name,\n);\n`,
    [10, 20, 30, 34, 38, 42, 46, 50, 80],
  ],
  [
    'the same divider line, with a literal operand:  import(\\n  //////...\\n  "./shared")',
    (n) => `const load = () => import(\n  ${'/'.repeat(n)}\n  './shared',\n);\n`,
    [10, 30, 50, 80],
  ],
  [
    'a line comment naming n addresses:  import(\\n  // see https://a.example/1 https://a.example/2 ...\\n  name)',
    (n) => `const load = (name: string) => import(\n  // see ${Array.from({ length: n }, (_, i) => `https://a.example/${i}`).join(' ')}\n  name,\n);\n`,
    [1, 5, 10, 15, 20, 24, 28, 32],
  ],
  [
    'n times "import(/*" with no closing "*/" anywhere',
    (n) => 'import(/*'.repeat(n),
    [1000, 2000, 4000, 8000],
  ],
  // Added in v2 (the four shapes above are unchanged).
  [
    'n times "import(/*" with no closing "*/" anywhere, at 100, 200, and 400 kB',
    (n) => 'import(/*'.repeat(n),
    [11_112, 22_223, 44_445],
  ],
  [
    'n times "import/*" with no closing "*/" anywhere',
    (n) => 'import/*'.repeat(n),
    [1000, 4000, 12_500, 25_000, 50_000],
  ],
  [
    'n times "import(//" on one line (a line comment runs to the end of the line)',
    (n) => 'import(//'.repeat(n),
    [1000, 4000, 11_112, 44_445],
  ],
  [
    'n times "import(\'./a\' as /*" with no closing "*/" anywhere',
    (n) => "import('./a' as /*".repeat(n),
    [1000, 5556, 22_223],
  ],
  [
    'valid text: n lines of "import(/* chunk (a) */ name);"',
    (n) => 'import(/* chunk (a) */ name);\n'.repeat(n),
    [1000, 10_000, 40_000],
  ],
  [
    'valid text: one "import(" then n opening parentheses, a literal, and n closing ones',
    (n) => `import(${'('.repeat(n)}'./shared'${')'.repeat(n)});\n`,
    [1000, 100_000],
  ],
  // Added in v3 (the ten shapes above are unchanged).
  [
    'n times "require!/*" with no closing "*/" anywhere, at 10, 100, 200, 400, and 800 kB',
    (n) => 'require!/*'.repeat(n),
    [1000, 10_000, 20_000, 40_000, 80_000],
  ],
  [
    'n times "require?./*" with no closing "*/" anywhere',
    (n) => 'require?./*'.repeat(n),
    [1000, 9091, 36_364],
  ],
  [
    'n times "import(/*" with no closing "*/" anywhere, at 800 kB',
    (n) => 'import(/*'.repeat(n),
    [88_889],
  ],
  [
    'n times "require!", "require?.", "require<", and "import(\'\\" at 400 kB each',
    (n) => ['require!', 'require?.', 'require<', "import('\\"][n].repeat(50_000),
    [0, 1, 2, 3],
  ],
  [
    'valid text: n lines of "const m = require!<Locale>(/* chunk (a) */ name);"',
    (n) => 'const m = require!<Locale>(/* chunk (a) */ name);\n'.repeat(n),
    [1000, 10_000, 40_000],
  ],
];

for (const [label, make, sizes] of shapes) {
  console.log(label);
  for (const n of sizes) {
    const body = make(n);
    console.log(`      n=${String(n).padStart(5)}  ${String(body.length).padStart(6)} characters  ${time(body)}`);
  }
}
rmSync(root, { recursive: true, force: true });
