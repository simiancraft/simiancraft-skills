/**
 * Executes the three count parses of skills/burn-down-github-issues/loop.ts as they are written in
 * one checkout, one raw value at a time, and prints what each takes or refuses.
 *
 *   bun 00316-2026-12-25-parse-probe.ts <checkout>
 *
 * The three pieces are cut out of the text of loop.ts (`const CONCURRENCY = (() => { ... })();`,
 * `const MAX_POINTS = (() => { ... })();`, and `function countOption(...) { ... }`), compiled with
 * Bun's own transpiler, and run with stand-ins for the four names they read: `opt` answers the raw
 * value for every option name, `CONFIG` is { concurrency: 2, maxPoints: 5, limit: 5 },
 * `console.error` keeps the message, and `process.exit` records its code. Nothing else of loop.ts
 * runs, so no config is loaded and no tracker is read. A piece the checkout does not have prints as
 * `(not in this checkout)`.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const checkout = realpathSync(process.argv[2] ?? '.');
const source = readFileSync(join(checkout, 'skills/burn-down-github-issues/loop.ts'), 'utf8');

function cut(start: string, end: string): string | null {
  const from = source.indexOf(start);
  if (from < 0) return null;
  const to = source.indexOf(end, from);
  return to < 0 ? null : source.slice(from, to + end.length);
}

const pieces = {
  '--concurrency': { code: cut('const CONCURRENCY = (() => {', '})();'), answer: 'CONCURRENCY' },
  '--max-points': { code: cut('const MAX_POINTS = (() => {', '})();'), answer: 'MAX_POINTS' },
  '--limit': { code: cut('function countOption(', '\n}\n'), answer: "countOption('limit', CONFIG.limit)" },
} as const;

const transpiler = new Bun.Transpiler({ loader: 'ts' });

function run(piece: { code: string | null; answer: string }, raw: string | undefined): string {
  if (piece.code === null) return '(not in this checkout)';
  const messages: string[] = [];
  class Exit {
    constructor(readonly code: number) {}
  }
  const body = `${transpiler.transformSync(piece.code)}\nreturn ${piece.answer};`;
  try {
    const value = new Function('opt', 'CONFIG', 'console', 'process', body)(
      () => raw,
      { concurrency: 2, maxPoints: 5, limit: 5 },
      { error: (message: string) => messages.push(message) },
      {
        exit: (code: number) => {
          throw new Exit(code);
        },
      },
    );
    return `takes ${String(value)}`;
  } catch (error) {
    if (error instanceof Exit) return `refuses, exit ${error.code}: ${messages.join(' / ')}`;
    throw error;
  }
}

const values: (string | undefined)[] = [
  undefined, '1', '2', '3', '64', '0', '-1', '1.5', 'abc', '', ' ',
  '2.0', '1e2', '0x10', '0b11', ' 3 ', '+4', '03', '1_000', '1,5', 'Infinity', 'NaN',
  '9007199254740993', '1e400', 'true', '--dry-run',
];

const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
console.log('# The count parses of loop.ts, cut from its text and executed one raw value at a time');
console.log(`# commit checked out: ${head}`);
console.log(`# bun ${Bun.version}; captured ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}`);
console.log('# stand-in config: concurrency 2, maxPoints 5, limit 5');
console.log('');
let same = 0;
let differ = 0;
for (const raw of values) {
  const shown = raw === undefined ? '(option absent)' : JSON.stringify(raw);
  const answers = Object.entries(pieces).map(([name, piece]) => [name, run(piece, raw)] as const);
  console.log(`raw ${shown}`);
  for (const [name, answer] of answers) console.log(`    ${name.padEnd(14)} ${answer}`);
  const [concurrency, maxPoints] = answers.map(([, answer]) =>
    answer.replace(/--(concurrency|max-points)/, '--<name>').replace(/^takes \d+$/, (taken) => (raw === undefined ? 'takes the config' : taken)),
  );
  if (concurrency === maxPoints) same += 1;
  else differ += 1;
}
console.log('');
if (pieces['--concurrency'].code === null) {
  console.log('the --concurrency parse is not in this checkout; there is nothing to compare');
  process.exit(0);
}
console.log(
  `rows where --concurrency and --max-points give the same answer (the option's name and the config fallback aside): ${same} of ${values.length}; rows where they differ: ${differ}`,
);
