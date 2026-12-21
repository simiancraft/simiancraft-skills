/**
 * land-mutants.ts: run from the root of a scratch checkout, `bun <this file>`.
 *
 * Rewrites one rule of skills/fix-github-issue/lib/land.ts at a time, runs
 * `bun test skills/fix-github-issue/lib/land.test.ts`, and prints which tests fail. The file is
 * put back after every mutant; use a checkout you can throw away all the same.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = join(process.cwd(), 'skills/fix-github-issue/lib/land.ts');
const TEST = 'skills/fix-github-issue/lib/land.test.ts';
const original = readFileSync(FILE, 'utf8');

const CHECK = `  const points = pointsOf(labels.map((name) => ({ name })));
  if (points !== null && points > ceilingFor(labels, points, ceiling)) {`;
const MESSAGE =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the text searched for is source code.
  'so give --max-points ${points} with it';

const MUTANTS: Array<{ id: string; what: string; find: string; replace: string }> = [
  {
    id: 'M1',
    what: 'no size check at all (the rule before this change)',
    find: CHECK,
    replace: `  const points = pointsOf(labels.map((name) => ({ name })));
  if (points !== null && false) {`,
  },
  {
    id: 'M2',
    what: 'refuses a size equal to the ceiling (>= for >)',
    find: 'points > ceilingFor(labels, points, ceiling)',
    replace: 'points >= ceilingFor(labels, points, ceiling)',
  },
  {
    id: 'M3',
    what: 'ignores loop/work-whole (the bare ceiling for ceilingFor)',
    find: 'points > ceilingFor(labels, points, ceiling)',
    replace: 'points > ceiling',
  },
  {
    id: 'M4',
    what: 'reads the first size label, not the largest',
    find: 'const points = pointsOf(labels.map((name) => ({ name })));',
    replace:
      'const points = pointsOf(labels.filter((name) => name.startsWith("size:")).slice(0, 1).map((name) => ({ name })));',
  },
  {
    id: 'M5',
    what: 'refuses an issue with no size label',
    find: 'points !== null && points > ceilingFor(labels, points, ceiling)',
    replace: 'points === null || points > ceilingFor(labels, points, ceiling)',
  },
  {
    id: 'M6',
    what: 'the hint names the ceiling, not the size',
    find: MESSAGE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the replacement is source code.
    replace: 'so give --max-points ${ceiling} with it',
  },
  {
    id: 'M7',
    what: 'asks the size first, before the dead-letter and other-park refusals',
    find: "  const dlq = labels.find((name) => name === 'loop/dlq' || name.startsWith('loop/dlq:'));",
    replace: `  const early = pointsOf(labels.map((name) => ({ name })));
  if (early !== null && early > ceilingFor(labels, early, ceiling)) return \`it is sized \${early}, over the ceiling of \${ceiling}; --land does not raise the ceiling, so give --max-points \${early} with it\`;
  const dlq = labels.find((name) => name === 'loop/dlq' || name.startsWith('loop/dlq:'));`,
  },
];

function failures(): { exit: number; failed: string[] } {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.CLAUDECODE;
  const proc = Bun.spawnSync(['bun', 'test', TEST], { cwd: process.cwd(), env, stderr: 'pipe' });
  const out = proc.stdout.toString() + proc.stderr.toString();
  const failed = [
    ...new Set(
      out
        .split('\n')
        .filter((line) => line.startsWith('(fail) '))
        .map((line) => line.replace(/^\(fail\) /, '').replace(/ \[[\d.]+ms\]$/, '')),
    ),
  ];
  return { exit: proc.exitCode ?? -1, failed };
}

let survived = 0;
try {
  const clean = failures();
  console.log(`unmutated: exit ${clean.exit}, ${clean.failed.length} failing`);
  for (const mutant of MUTANTS) {
    const count = original.split(mutant.find).length - 1;
    if (count !== 1) throw new Error(`${mutant.id}: the text to rewrite occurs ${count} times`);
    writeFileSync(FILE, original.replace(mutant.find, mutant.replace));
    const { exit, failed } = failures();
    if (failed.length === 0) survived++;
    console.log(
      `\n${mutant.id} ${mutant.what}\n  ${failed.length === 0 ? 'SURVIVED' : 'killed'} (exit ${exit}, ${failed.length} failing)`,
    );
    for (const name of failed) console.log(`    ${name}`);
  }
} finally {
  writeFileSync(FILE, original);
}
console.log(`\n${MUTANTS.length} mutants, ${MUTANTS.length - survived} killed, ${survived} survived`);
