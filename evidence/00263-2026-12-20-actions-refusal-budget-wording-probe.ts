/**
 * Live, read-only probe of readActionsRefusal against real check runs that GitHub refused to start
 * because an Actions budget stopped further use. Same tracker read as
 * 00263-2026-12-20-actions-refusal-live-probe.ts.
 *
 * Run from the root of a checkout of simiancraft/simiancraft-skills at the commit under test:
 *
 *   bun run <path to this file>
 *
 * It imports skills/fix-github-issue/lib/actions-refusal.ts from the working directory and hands it
 * a tracker read that starts the real `gh`. The read refuses anything that is not a `gh api` GET
 * (no method flag, no field flag, no input), prints every argv it is asked for with the number of
 * lines gh answered and each annotation line, and throws on a non-zero exit as the default read of awaitGreenChecks does.
 * Nothing here writes to any repository.
 */
import { resolve } from 'node:path';

type Refusal = {
  provider: string;
  causes: string[];
  reason: string;
  evidence: Array<{ check: string; checkRunId: number; cause: string; message: string }>;
  unevidenced: string[];
};
type Query = { repo: string; sha: string; failedChecks: string[] };
type Module = {
  refusalCause: (message: string) => string | null;
  readActionsRefusal: (query: Query, read: (argv: string[]) => string) => Refusal | null;
};

const { refusalCause, readActionsRefusal } = (await import(
  resolve(process.cwd(), 'skills/fix-github-issue/lib/actions-refusal.ts')
)) as Module;

const WRITES = new Set(['-X', '--method', '-f', '-F', '--field', '--raw-field', '--input']);

function liveRead(argv: string[]): string {
  if (argv[0] !== 'gh' || argv[1] !== 'api' || argv.some((arg) => WRITES.has(arg)))
    throw new Error(`refused, not a gh api GET: ${argv.join(' ')}`);
  const proc = Bun.spawnSync(argv, { stderr: 'pipe' });
  const out = proc.stdout.toString();
  const lines = out.split('\n').filter((line) => line.trim() !== '').length;
  if (proc.exitCode !== 0) {
    const why = proc.stderr.toString().trim().split('\n')[0];
    console.log(`  read: ${argv.join(' ')}\n        -> exit ${proc.exitCode}: ${why}`);
    throw new Error(why);
  }
  console.log(`  read: ${argv.join(' ')}\n        -> exit 0, ${lines} line(s)`);
  // The annotation messages gh answered, so the transcript shows what the reader was given.
  if (argv.some((arg) => arg.includes('/annotations')))
    for (const line of out.split('\n').filter((l) => l.trim() !== ''))
      console.log(`           | ${line}`);
  return out;
}

const CASES: Array<{ title: string; query: Query }> = [
  {
    title: 'B1 a head whose two jobs GitHub refused because of an Actions budget',
    query: {
      repo: 'larszu/lz-media-station',
      sha: '55c9f0682ef6568972f0e78bb710d795ad4deaae',
      failedChecks: ['build', 'check'],
    },
  },
  {
    title: 'B2 a second repository whose jobs were refused the same way',
    query: {
      repo: 'MWest2020/roguelite',
      sha: '11c1d1fc74b5cb786bac5877cf51525413568ec3',
      failedChecks: ['export', 'test'],
    },
  },
];

const BUDGET = 'The job was not started because an Actions budget is preventing further use.';
console.log(`refusalCause(${JSON.stringify(BUDGET)})`);
console.log(`  returned ${JSON.stringify(refusalCause(BUDGET))}`);

let refusals = 0;
let nulls = 0;
for (const { title, query } of CASES) {
  console.log(`\n== ${title}`);
  console.log(`  query: ${JSON.stringify(query)}`);
  let answer: Refusal | null;
  try {
    answer = readActionsRefusal(query, liveRead);
  } catch (error) {
    console.log(`  THREW ${String(error)}`);
    continue;
  }
  if (answer === null) {
    nulls++;
    console.log('  returned null');
  } else {
    refusals++;
    console.log(`  returned ${JSON.stringify(answer, null, 2).replaceAll('\n', '\n  ')}`);
  }
}
console.log(`\n${CASES.length} case(s): ${refusals} refusal(s), ${nulls} null(s)`);
