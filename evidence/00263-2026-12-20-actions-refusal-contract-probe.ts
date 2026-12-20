/**
 * Offline probe of readActionsRefusal for behaviour the committed tests do not pin.
 *
 * Run from the root of a checkout of simiancraft/simiancraft-skills at the commit under test:
 *
 *   bun run <path to this file>
 *
 * Every read is answered from the tables below; nothing touches the network.
 */
import { resolve } from 'node:path';

type Query = { repo: string; sha: string; failedChecks: string[] };
type Module = {
  readActionsRefusal: (query: Query, read: (argv: string[]) => string) => unknown;
};
const { readActionsRefusal } = (await import(
  resolve(process.cwd(), 'skills/fix-github-issue/lib/actions-refusal.ts')
)) as Module;

const BILLING =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";
const LOCKED = 'The job was not started because your account is locked due to a billing issue.';
const ORDINARY = 'Process completed with exit code 1.';
const SHA = 'a'.repeat(40);
const QUERY = { repo: 'o/r', sha: SHA, failedChecks: ['build'] };

type Run = { id: number; name: string };
/** A reader over fixed tables: check runs for the one head, annotations by check run id. */
function reader(runs: Run[], annotations: Record<number, unknown[]>) {
  return (argv: string[]): string => {
    const path = argv.find((arg) => arg.startsWith('repos/')) ?? '';
    const lines = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n');
    if (path.includes('/commits/'))
      return lines(
        runs.map((run) => ({ ...run, sha: SHA, conclusion: 'failure', app: 'github-actions' })),
      );
    const id = Number(path.match(/check-runs\/(\d+)\/annotations/)?.[1]);
    return lines(annotations[id] ?? []);
  };
}

const CASES: Array<{ title: string; query: Query; read: (argv: string[]) => string }> = [
  {
    title: 'O1 a message that is not a string, then a refusal, on the same run',
    query: QUERY,
    read: reader([{ id: 7, name: 'build' }], { 7: [{ message: null }, { message: BILLING }] }),
  },
  {
    title: 'O2 two refusal annotations on one run (billing, then locked)',
    query: QUERY,
    read: reader([{ id: 7, name: 'build' }], { 7: [{ message: BILLING }, { message: LOCKED }] }),
  },
  {
    title: 'O3 a failed check with no refusal named twice in failedChecks',
    query: { ...QUERY, failedChecks: ['build', 'lint', 'lint'] },
    read: reader(
      [
        { id: 7, name: 'build' },
        { id: 8, name: 'lint' },
      ],
      { 7: [{ message: BILLING }], 8: [{ message: ORDINARY }] },
    ),
  },
  {
    title: 'O4 two failed runs under one name: one refused, one failed on code',
    query: QUERY,
    read: reader(
      [
        { id: 7, name: 'build' },
        { id: 8, name: 'build' },
      ],
      { 7: [{ message: BILLING }], 8: [{ message: ORDINARY }] },
    ),
  },
  {
    title: 'O5 a read that throws something that is not an Error',
    query: QUERY,
    read: () => {
      throw 'gh exited 1';
    },
  },
  {
    title: 'O6 a read that answers something that is not a string',
    query: QUERY,
    read: (() => undefined) as unknown as (argv: string[]) => string,
  },
];

let threw = 0;
for (const { title, query, read } of CASES) {
  console.log(`\n== ${title}`);
  console.log(`  failedChecks: ${JSON.stringify(query.failedChecks)}`);
  try {
    const answer = readActionsRefusal(query, read);
    console.log(`  returned ${JSON.stringify(answer, null, 2).replaceAll('\n', '\n  ')}`);
  } catch (error) {
    threw++;
    console.log(`  THREW ${String(error)}`);
  }
}
console.log(`\n${CASES.length} case(s), ${threw} threw`);
