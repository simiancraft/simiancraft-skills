/**
 * What the `checkoutAt` assertion notices. `lane-git.test.ts` ('runs checkoutAt, which leaves git to
 * find the repository, in the main checkout alone') reads every `checkoutAt(` in the non-test
 * sources and accepts two spellings: the declaration, and a call whose first argument begins
 * `ctx.repoRoot`. This script adds one call of `checkoutAt` at a time to a production file in the
 * checkout given, runs that test file, prints whether it failed and on which test, and puts the
 * file back. Each row says whether the added call would run git in a lane or in the main checkout,
 * so a miss and a false alarm can be told apart.
 *
 *   bun 00304-2026-12-25-inventory-edits-v2.ts <checkout>
 *
 * The ten additions of the first script (other ways of starting git) are not repeated here; it runs
 * unchanged beside this one. Run it only in a scratch checkout: it edits production files in place
 * while the test runs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('usage: inventory-edits-v2.ts <checkout>');

const LIB = 'skills/fix-github-issue/lib';
const TEST = ['bun', 'test', `${LIB}/lane-git.test.ts`];

type Edit = { id: string; file: string; where: 'a lane' | 'the main checkout'; what: string; append: string };

const EDITS: Edit[] = [
  {
    id: 'K01',
    file: `${LIB}/lane.ts`,
    where: 'a lane',
    what: 'checkoutAt(holder.dir), the call the revision removed from releaseBranch',
    append: 'export const probeK01 = (holder: { dir: string }) => checkoutAt(holder.dir);\n',
  },
  {
    id: 'K02',
    file: `${LIB}/lane.ts`,
    where: 'a lane',
    what: 'checkoutAt(path), the call the revision removed from keepReason',
    append: 'export const probeK02 = (path: string) => checkoutAt(path);\n',
  },
  {
    id: 'K03',
    file: `${LIB}/lane.ts`,
    where: 'a lane',
    what: 'the same call broken over lines, as the formatter breaks a long one',
    append: 'export const probeK03 = (path: string) =>\n  checkoutAt(\n    path,\n  );\n',
  },
  {
    id: 'K04',
    file: `${LIB}/lane.ts`,
    where: 'a lane',
    what: 'an argument that begins with the accepted words and names a lane: checkoutAt(ctx.repoRoot && path)',
    append:
      'export const probeK04 = (ctx: Context, path: string) => checkoutAt(ctx.repoRoot && path);\n',
  },
  {
    id: 'K05',
    file: `${LIB}/lane.ts`,
    where: 'the main checkout',
    what: 'the main checkout held in a variable: const root = ctx.repoRoot; checkoutAt(root)',
    append:
      'export const probeK05 = (ctx: Context) => {\n  const root = ctx.repoRoot;\n  return checkoutAt(root);\n};\n',
  },
  {
    id: 'K06',
    file: `${LIB}/lane.ts`,
    where: 'a lane',
    what: 'checkoutAt under another name in the same file: const seen = checkoutAt; seen(path)',
    append:
      'export const probeK06 = (path: string) => {\n  const seen = checkoutAt;\n  return seen(path);\n};\n',
  },
  {
    id: 'K07',
    file: `${LIB}/lane.ts`,
    where: 'a lane',
    what: 'the accepted words exactly, over a ctx that is not the context: const ctx = { repoRoot: path }; checkoutAt(ctx.repoRoot)',
    append:
      'export const probeK07 = (path: string) => {\n  const ctx = { repoRoot: path };\n  return checkoutAt(ctx.repoRoot);\n};\n',
  },
  {
    id: 'K08',
    file: `${LIB}/staleness.ts`,
    where: 'a lane',
    what: 'checkoutAt imported under another name into a second file: import { checkoutAt as seenAt }; seenAt(cwd)',
    append:
      "import { checkoutAt as seenAt } from './lane.ts';\nexport const probeK08 = (cwd: string) => seenAt(cwd);\n",
  },
  {
    id: 'K09',
    file: `${LIB}/staleness.ts`,
    where: 'a lane',
    what: 'checkoutAt imported by its own name into a second file and called with a lane: checkoutAt(cwd)',
    append:
      "import { checkoutAt } from './lane.ts';\nexport const probeK09 = (cwd: string) => checkoutAt(cwd);\n",
  },
];

function run(): { exit: number; fails: string[]; totals: string; error: string | null } {
  const proc = Bun.spawnSync(['timeout', '-s', 'KILL', '120', ...TEST], {
    cwd: checkout,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const text = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const fails = [
    ...new Set(
      [...text.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((m) => m[1] as string),
    ),
  ];
  const totals = [...text.matchAll(/^\s*(\d+ (?:pass|fail|error)s?)$/gm)].map((m) => m[1]).join(', ');
  const error = /^(?:error|SyntaxError|TypeError|ReferenceError): .*$/m.exec(text);
  return { exit: proc.exitCode ?? -1, fails, totals, error: error ? error[0] : null };
}

console.log(`test command: ${TEST.join(' ')}`);
const clean = run();
console.log(`the unedited tree: exit ${clean.exit}; ${clean.totals}`);
console.log('');
const count = { laneNoticed: 0, laneMissed: 0, mainNoticed: 0, mainPassed: 0 };
for (const edit of EDITS) {
  const path = join(checkout, edit.file);
  const original = readFileSync(path, 'utf8');
  let result: ReturnType<typeof run>;
  try {
    writeFileSync(path, `${original}\n${edit.append}`);
    result = run();
  } finally {
    writeFileSync(path, original);
  }
  console.log(`${edit.id}  ${edit.file}  would run git in ${edit.where}: ${edit.what}`);
  if (result.exit === 0) {
    if (edit.where === 'a lane') count.laneMissed++;
    else count.mainPassed++;
    console.log(`      NOT NOTICED: the test file passes (${result.totals})`);
  } else {
    if (edit.where === 'a lane') count.laneNoticed++;
    else count.mainNoticed++;
    for (const fail of result.fails.length ? result.fails : [result.error ?? `exit ${result.exit}`])
      console.log(`      noticed: ${fail}`);
  }
}
console.log('');
console.log(
  `additions that would run git in a lane: ${count.laneNoticed + count.laneMissed}; noticed: ${count.laneNoticed}; not noticed: ${count.laneMissed}`,
);
console.log(
  `additions that would run git in the main checkout: ${count.mainNoticed + count.mainPassed}; noticed (a false alarm): ${count.mainNoticed}; not noticed: ${count.mainPassed}`,
);
