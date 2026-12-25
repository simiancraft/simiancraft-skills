/**
 * What the inventory test notices. `lane-git.test.ts` ('git spawned without the shell, across the
 * skills') holds a table of the files that start git without `sh`, and `references/pipeline.md`
 * says of it that a git process added later 'fails until it is listed'. This script adds one new
 * way of starting git at a time to a production file in the checkout given, runs that test file,
 * prints whether it failed and on which test, and puts the file back.
 *
 *   bun 00304-2026-12-25-inventory-edits.ts <checkout>
 *
 * Run it only in a scratch checkout: it edits production files in place while the test runs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('usage: inventory-edits.ts <checkout>');

const LIB = 'skills/fix-github-issue/lib';
const TEST = ['bun', 'test', `${LIB}/lane-git.test.ts`];

type Edit = { id: string; file: string; what: string; append: string };

const EDITS: Edit[] = [
  {
    id: 'I01',
    file: `${LIB}/staleness.ts`,
    what: 'a file not in the table gains Bun.spawnSync([git ...]) on one line',
    append: "export const probeI01 = (cwd: string) => Bun.spawnSync(['git', 'status'], { cwd });\n",
  },
  {
    id: 'I02',
    file: `${LIB}/staleness.ts`,
    what: 'a file not in the table gains the same call broken over lines, as the formatter breaks a long one',
    append:
      "export const probeI02 = (cwd: string) =>\n  Bun.spawnSync(\n    ['git', 'ls-remote', '--heads', 'origin', 'refs/heads/main'],\n    { cwd, stdout: 'pipe', stderr: 'pipe' },\n  );\n",
  },
  {
    id: 'I03',
    file: `${LIB}/pipeline.ts`,
    what: 'a file already in the table gains one more Bun.spawn([git ...])',
    append: "export const probeI03 = (cwd: string) => Bun.spawn(['git', 'status'], { cwd });\n",
  },
  {
    id: 'I04',
    file: `${LIB}/lane.ts`,
    what: 'probeGit, which binds nothing, called with a directory other than ctx.repoRoot',
    append: "export const probeI04 = (dir: string) => probeGit(dir, ['symbolic-ref', '-q', 'HEAD']);\n",
  },
  {
    id: 'I05',
    file: `${LIB}/staleness.ts`,
    what: 'the argument list held in a variable: const argv = [git ...]; Bun.spawnSync(argv)',
    append:
      "export const probeI05 = (cwd: string) => {\n  const argv = ['git', 'status'];\n  return Bun.spawnSync(argv, { cwd });\n};\n",
  },
  {
    id: 'I06',
    file: `${LIB}/staleness.ts`,
    what: 'the object form: Bun.spawnSync({ cmd: [git ...] })',
    append:
      "export const probeI06 = (cwd: string) => Bun.spawnSync({ cmd: ['git', 'status'], cwd });\n",
  },
  {
    id: 'I07',
    file: `${LIB}/staleness.ts`,
    what: 'git under a leading wrapper: Bun.spawnSync([env, git ...])',
    append:
      "export const probeI07 = (cwd: string) => Bun.spawnSync(['env', 'git', 'status'], { cwd });\n",
  },
  {
    id: 'I08',
    file: `${LIB}/staleness.ts`,
    what: 'the Bun shell: Bun.$`git status`',
    append: 'export const probeI08 = (cwd: string) => Bun.$`git status`.cwd(cwd).quiet();\n',
  },
  {
    id: 'I09',
    file: `${LIB}/staleness.ts`,
    what: 'node:child_process: spawnSync(git, [...])',
    append:
      "export const probeI09 = async (cwd: string) =>\n  (await import('node:child_process')).spawnSync('git', ['status'], { cwd });\n",
  },
  {
    id: 'I10',
    file: `${LIB}/staleness.ts`,
    what: 'a lane call through the shell helper by another name than git: sh(ctx, [/usr/bin/git ...], cwd)',
    append:
      "export const probeI10 = (ctx: Context, cwd: string) => sh(ctx, ['/usr/bin/git', 'status'], cwd);\n",
  },
];

function run(): { exit: number; fails: string[]; totals: string } {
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
  return { exit: proc.exitCode ?? -1, fails, totals };
}

console.log(`test command: ${TEST.join(' ')}`);
const clean = run();
console.log(`the unedited tree: exit ${clean.exit}; ${clean.totals}`);
console.log('');
let noticed = 0;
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
  console.log(`${edit.id}  ${edit.file}  ${edit.what}`);
  if (result.exit === 0) console.log(`      NOT NOTICED: the test file passes (${result.totals})`);
  else {
    noticed++;
    for (const fail of result.fails.length ? result.fails : [`exit ${result.exit}`])
      console.log(`      noticed: ${fail}`);
  }
}
console.log('');
console.log(`additions: ${EDITS.length}; noticed: ${noticed}; not noticed: ${EDITS.length - noticed}`);
