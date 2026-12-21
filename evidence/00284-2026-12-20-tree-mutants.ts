// tree-mutants.ts
//
// Single-edit mutants of the production tracker read, `ghIo(ctx).view` in
// skills/carve-github-issue/lib/tree.ts, for the head that rethrows a transport failure from the
// issue read and from the comments read. The runner below is the one in mutants-v3.ts, unchanged.
//
// Run from the root of a scratch checkout of the head (never a working checkout: files are edited
// and restored). Each mutant is one find-and-replace. For each, the three test files named in
// FOCUSED are run; with WHOLE_SUITE=1 a mutant they do not catch is then run against the whole
// suite (`bun test`). ONLY=T1,T2 limits the pass to the mutants named. The file is put back after
// every mutant.
import { readFileSync, writeFileSync } from 'node:fs';

const TREE = 'skills/carve-github-issue/lib/tree.ts';
const FOCUSED = [
  'skills/carve-github-issue/lib/carve.test.ts',
  'skills/burn-down-github-issues/lib/pressure.test.ts',
  'skills/fix-github-issue/lib/pipeline.failures.test.ts',
];
const FIRST =
  "        if (error instanceof TransportFailure) throw error;\n        if (/could not resolve|not found|404/i.test((error as Error).message)) return null;\n";
const SECOND = '        if (error instanceof TransportFailure) throw error;\n        throw new Error(\n';

type Mutant = { id: string; what: string; file: string; edits: Array<[string, string]> };
const MUTANTS: Mutant[] = [
  {
    id: 'T1',
    what: 'issue read: the rethrow of a transport failure removed (the catch as it was at 3403ba4)',
    file: TREE,
    edits: [[FIRST, "        if (/could not resolve|not found|404/i.test((error as Error).message)) return null;\n"]],
  },
  {
    id: 'T2',
    what: 'comments read: the rethrow of a transport failure removed (the catch as it was at 3403ba4)',
    file: TREE,
    edits: [[SECOND, '        throw new Error(\n']],
  },
  {
    id: 'T3',
    what: 'issue read: the rethrow moved after the missing-issue match',
    file: TREE,
    edits: [
      [
        FIRST,
        "        if (/could not resolve|not found|404/i.test((error as Error).message)) return null;\n        if (error instanceof TransportFailure) throw error;\n",
      ],
    ],
  },
  {
    id: 'T4',
    what: 'issue read: the missing-issue match removed, so a missing issue throws',
    file: TREE,
    edits: [[FIRST, '        if (error instanceof TransportFailure) throw error;\n']],
  },
  {
    id: 'T5',
    what: 'issue read: every error rethrown before the missing-issue match',
    file: TREE,
    edits: [[FIRST, FIRST.replace('error instanceof TransportFailure', 'error instanceof Error')]],
  },
  {
    id: 'T6',
    what: 'issue read: the rethrow inverted (everything but a transport failure rethrown)',
    file: TREE,
    edits: [[FIRST, FIRST.replace('error instanceof TransportFailure', '!(error instanceof TransportFailure)')]],
  },
  {
    id: 'T7',
    what: 'comments read: every error rethrown as it came, none wrapped',
    file: TREE,
    edits: [[SECOND, SECOND.replace('error instanceof TransportFailure', 'error instanceof Error')]],
  },
  {
    id: 'T8',
    what: 'comments read: the rethrow inverted (a transport failure wrapped, anything else thrown as it came)',
    file: TREE,
    edits: [[SECOND, SECOND.replace('error instanceof TransportFailure', '!(error instanceof TransportFailure)')]],
  },
  {
    id: 'T9',
    what: 'comments read: a transport failure thrown again as a new TransportFailure with the wrapped message',
    file: TREE,
    edits: [
      [
        SECOND,
        '        if (error instanceof TransportFailure)\n          throw new TransportFailure(`could not list the comments on #${n}: ${error.message}`);\n        throw new Error(\n',
      ],
    ],
  },
  {
    id: 'T10',
    what: 'issue read: a transport failure thrown again as a plain Error with the same message',
    file: TREE,
    edits: [[FIRST, FIRST.replace('throw error;', 'throw new Error(error.message);')]],
  },
];

const run = (argv: string[], limitSeconds: number) => {
  const proc = Bun.spawnSync(['timeout', '-s', 'KILL', String(limitSeconds), 'bun', 'test', ...argv], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const out = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const failed = [...new Set(out.split('\n').filter((line) => line.startsWith('(fail)')))];
  const never = proc.exitCode === null || proc.exitCode === 137 || proc.signalCode === 'SIGKILL';
  const errors = out.split('\n').filter((line) => /^error: |ReferenceError|SyntaxError/.test(line));
  return { code: proc.exitCode, failed, never, errors };
};

const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD']).stdout.toString().trim();
console.log(`mutants: one edit each, at ${head}`);
console.log(`bun ${Bun.version}`);
console.log(`focused files: ${FOCUSED.join(', ')}`);
const clean = run(FOCUSED, 120);
console.log(`unedited: focused run exits ${clean.code}, ${clean.failed.length} failing test(s)\n`);

const only = (process.env.ONLY ?? '').split(',').filter(Boolean);
const wholeSuite = process.env.WHOLE_SUITE === '1';
console.log(`whole suite for mutants the focused files do not catch: ${wholeSuite ? 'run' : 'not run'}${only.length ? `; only ${only.join(', ')}` : ''}\n`);
let caught = 0;
let caughtByWhole = 0;
let never = 0;
const survivors: string[] = [];
for (const mutant of MUTANTS) {
  if (only.length > 0 && !only.includes(mutant.id)) continue;
  const original = readFileSync(mutant.file, 'utf8');
  let text = original;
  let applied = true;
  for (const [from, to] of mutant.edits) {
    if (text.split(from).length !== 2) applied = false;
    text = text.replace(from, to);
  }
  console.log(`${mutant.id}  ${mutant.what}  [${mutant.file.split('/').at(-1)}]`);
  if (!applied) {
    console.log('  NOT APPLIED: an edit did not match exactly once\n');
    continue;
  }
  writeFileSync(mutant.file, text);
  try {
    const focused = run(FOCUSED, 120);
    if (focused.never) {
      never++;
      console.log('  focused run: never ended (killed at 120 s)');
    } else if (focused.failed.length > 0 || focused.code !== 0) {
      caught++;
      console.log(`  focused run: CAUGHT, ${focused.failed.length} failing test(s), exit ${focused.code}`);
      for (const line of focused.failed.slice(0, 8)) console.log(`    ${line.replace(/ \[[0-9.]+ms\]$/, '')}`);
      if (focused.failed.length > 8) console.log(`    ... and ${focused.failed.length - 8} more`);
      if (focused.failed.length === 0) for (const line of focused.errors.slice(0, 3)) console.log(`    ${line}`);
    } else {
      console.log('  focused run: not caught (exit 0)');
      if (!wholeSuite) {
        survivors.push(mutant.id);
        continue;
      }
      const whole = run([], 600);
      if (whole.never) {
        never++;
        console.log('  whole suite: never ended (killed at 600 s)');
      } else if (whole.failed.length > 0 || whole.code !== 0) {
        caughtByWhole++;
        console.log(`  whole suite: CAUGHT, ${whole.failed.length} failing test(s), exit ${whole.code}`);
        for (const line of whole.failed.slice(0, 8)) console.log(`    ${line.replace(/ \[[0-9.]+ms\]$/, '')}`);
      } else {
        survivors.push(mutant.id);
        console.log('  whole suite: SURVIVED (exit 0, no failing test)');
      }
    }
  } finally {
    writeFileSync(mutant.file, original);
  }
  console.log();
}
const status = Bun.spawnSync(['git', 'status', '--porcelain', '--', 'skills']).stdout.toString().trim();
console.log(
  `${only.length || MUTANTS.length} mutants: ${caught} caught by the focused files, ${caughtByWhole} caught only by the whole suite, ${never} never ended, ${survivors.length} ${wholeSuite ? 'survived the whole suite' : 'not caught by the focused files'}${survivors.length ? ` (${survivors.join(', ')})` : ''}`,
);
console.log(`files under skills/ left modified: ${status === '' ? 0 : status.split('\n').length}`);
