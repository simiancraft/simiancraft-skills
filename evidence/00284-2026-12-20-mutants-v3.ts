// mutants-v3.ts
//
// v3 of mutants.ts, for the head that reads the check suites whole (`--paginate --slurp`, no
// `--jq`) and picks the open suites out in TypeScript. M01 to M30 keep their ids and their edits,
// except M26, whose text is rewritten against the new argv (same mutation: the read made once).
// M31 to M43 are new: the argv of the check-suites read and each rule of the reading of its pages.
//
// Run from the root of a scratch checkout of the head (never a working checkout: files are edited
// and restored). Each mutant is one find-and-replace in one production file. For each, the four
// test files the change touches are run; with WHOLE_SUITE=1 a mutant they do not catch is then run
// against the whole suite (`bun test`). ONLY=M04a,M05a limits the pass to the mutants named. Each
// run is killed after its limit, and "never ended" is counted apart from "a test failed". The file
// is put back after every mutant.
import { readFileSync, writeFileSync } from 'node:fs';

const SHELL = 'skills/fix-github-issue/lib/shell.ts';
const PIPELINE = 'skills/fix-github-issue/lib/pipeline.ts';
const FOCUSED = [
  'skills/fix-github-issue/lib/pipeline.checks.test.ts',
  'skills/fix-github-issue/lib/pipeline.failures.test.ts',
  'skills/fix-github-issue/lib/shell.test.ts',
  'skills/burn-down-github-issues/lib/pressure.test.ts',
];

type Mutant = { id: string; what: string; file: string; edits: Array<[string, string]> };
const MUTANTS: Mutant[] = [
  {
    id: 'M01',
    what: 'recordThrow: the transport branch never taken',
    file: PIPELINE,
    edits: [['  if (error instanceof TransportFailure) {\n    say(', '  if (false) {\n    say(']],
  },
  {
    id: 'M02',
    what: 'awaitGreenChecks: the rollup read made once, not through readThroughOutage',
    file: PIPELINE,
    edits: [
      [
        "    const raw = await readThroughOutage(\n      () => io.read(['gh', 'pr', 'view', String(pr), '--json', 'statusCheckRollup,headRefOid']),\n      say,\n      io,\n      deadline,\n    );",
        "    const raw = io.read(['gh', 'pr', 'view', String(pr), '--json', 'statusCheckRollup,headRefOid']);",
      ],
    ],
  },
  {
    id: 'M03',
    what: 'awaitGreenChecks: the rollup read not bounded by the checks deadline',
    file: PIPELINE,
    edits: [['      say,\n      io,\n      deadline,\n    );', '      say,\n      io,\n    );']],
  },
  {
    id: 'M04a',
    what: 'pullRequestMatchesReview: the first read made once, not through readThroughOutage',
    file: PIPELINE,
    edits: [['  let view = await readThroughOutage(read, say);', '  let view = read();']],
  },
  {
    id: 'M04b',
    what: 'pullRequestMatchesReview: the read after a trailing head made once, not through readThroughOutage',
    file: PIPELINE,
    edits: [['    view = await readThroughOutage(read, say);', '    view = read();']],
  },
  {
    id: 'M05a',
    what: 'land: the first mergedAt read made once, not through readThroughOutage',
    file: PIPELINE,
    edits: [['  let merged = await readThroughOutage(readMerged, say);', '  let merged = readMerged();']],
  },
  {
    id: 'M05b',
    what: 'land: the mergedAt read after a null report made once, not through readThroughOutage',
    file: PIPELINE,
    edits: [['    merged = await readThroughOutage(readMerged, say);', '    merged = readMerged();']],
  },
  {
    id: 'M06',
    what: 'sh: classed on the whole message, command line included',
    file: SHELL,
    edits: [["cmd[0] === 'gh' && transportFailureIn(lastError)", "cmd[0] === 'gh' && transportFailureIn(message)"]],
  },
  {
    id: 'M07',
    what: 'sh: any command classed, not only gh',
    file: SHELL,
    edits: [["if (cmd[0] === 'gh' && transportFailureIn(lastError))", 'if (transportFailureIn(lastError))']],
  },
  {
    id: 'M08',
    what: 'the window is fifty minutes, not five',
    file: SHELL,
    edits: [['export const TRANSPORT_WINDOW_MS = 5 * 60_000;', 'export const TRANSPORT_WINDOW_MS = 50 * 60_000;']],
  },
  {
    id: 'M09',
    what: 'the backoff is capped at two minutes, not one',
    file: SHELL,
    edits: [['Math.min(5_000 * 2 ** retries, 60_000, left)', 'Math.min(5_000 * 2 ** retries, 120_000, left)']],
  },
  {
    id: 'M10',
    what: 'the backoff starts at ten seconds, not five',
    file: SHELL,
    edits: [['Math.min(5_000 * 2 ** retries, 60_000, left)', 'Math.min(10_000 * 2 ** retries, 60_000, left)']],
  },
  {
    id: 'M11',
    what: 'the window restarts at every failed read',
    file: SHELL,
    edits: [['      since ??= now;', '      since = now;']],
  },
  {
    id: 'M12',
    what: 'readThroughOutage: every failure is read again, not only a transport failure',
    file: SHELL,
    edits: [['      if (!(error instanceof TransportFailure)) throw error;\n', '']],
  },
  {
    id: 'M13',
    what: 'readThroughOutage: the backoff is one sleep a stop cannot end',
    file: SHELL,
    edits: [['      await stoppableSleep(backoff, io.sleep);', '      await io.sleep(backoff);']],
  },
  {
    id: 'M14',
    what: 'readThroughOutage: the window is not capped by the deadline',
    file: SHELL,
    edits: [['Math.min(since + TRANSPORT_WINDOW_MS, deadline) - now', 'since + TRANSPORT_WINDOW_MS - now']],
  },
  {
    id: 'M15',
    what: 'the status rule: a 5xx answer is not a transport failure',
    file: SHELL,
    edits: [["(answered[1] ?? answered[2]).startsWith('5')", "(answered[1] ?? answered[2]).startsWith('9')"]],
  },
  {
    id: 'M16',
    what: 'the status rule: any answered status is a transport failure',
    file: SHELL,
    edits: [["  if (answered) return (answered[1] ?? answered[2]).startsWith('5');", '  if (answered) return true;']],
  },
  {
    id: 'M17',
    what: 'TRANSPORT: the "error connecting to" pattern removed',
    file: SHELL,
    edits: [['  /error connecting to/i,\n', '']],
  },
  {
    id: 'M18',
    what: 'TRANSPORT: the EOF pattern takes any EOF, with no quoted URL',
    file: SHELL,
    edits: [['  /"https?:\\/\\/[^"]+": (unexpected )?EOF\\b/,', '  /EOF\\b/,']],
  },
  {
    id: 'M19',
    what: 'recordThrow: the transport settlement does not keep the lane',
    file: PIPELINE,
    edits: [
      [
        "anything already pushed survives`,\n    );\n    return { outcome: { outcome: 'failed', reason }, keepLane: true };",
        "anything already pushed survives`,\n    );\n    return { outcome: { outcome: 'failed', reason }, keepLane: false };",
      ],
    ],
  },
  {
    id: 'M20',
    what: 'the status rule skipped: the text patterns alone decide',
    file: SHELL,
    edits: [["  if (answered) return (answered[1] ?? answered[2]).startsWith('5');\n", '']],
  },
  {
    id: 'M21',
    what: 'the status rule: a 4xx answer is a transport failure too',
    file: SHELL,
    edits: [["(answered[1] ?? answered[2]).startsWith('5')", "/^[45]/.test(answered[1] ?? answered[2])"]],
  },
  {
    id: 'M22',
    what: 'ANSWERED: the closing status of a `gh: ... (HTTP ddd)` line is not read; the first HTTP ddd in the text decides',
    file: SHELL,
    edits: [['const ANSWERED = /^gh: .*\\(HTTP (\\d{3})\\)$|\\bHTTP (\\d{3})\\b/m;', 'const ANSWERED = /^gh: NEVER (\\d{3})$|\\bHTTP (\\d{3})\\b/m;']],
  },
  {
    id: 'M23',
    what: 'TRANSPORT: the "network is unreachable | no route to host" pattern removed',
    file: SHELL,
    edits: [['  /\\b(network is unreachable|no route to host)\\b/i,\n', '']],
  },
  {
    id: 'M24',
    what: 'TRANSPORT: only "network is unreachable" kept',
    file: SHELL,
    edits: [['  /\\b(network is unreachable|no route to host)\\b/i,', '  /\\b(network is unreachable)\\b/i,']],
  },
  {
    id: 'M25',
    what: 'TRANSPORT: only "no route to host" kept',
    file: SHELL,
    edits: [['  /\\b(network is unreachable|no route to host)\\b/i,', '  /\\b(no route to host)\\b/i,']],
  },
  {
    id: 'M26',
    what: 'openSuites: the check-suites read made once, not through readThroughOutage',
    file: PIPELINE,
    edits: [
      [
        "      const raw = await readThroughOutage(\n        () =>\n          io.read([\n            'gh',\n            'api',\n            '--paginate',\n            '--slurp',\n            `repos/${ctx.project.repo}/commits/${sha}/check-suites?per_page=100`,\n          ]),\n        say,\n        io,\n        deadline,\n      );",
        "      const raw = io.read([\n            'gh',\n            'api',\n            '--paginate',\n            '--slurp',\n            `repos/${ctx.project.repo}/commits/${sha}/check-suites?per_page=100`,\n          ]);",
      ],
    ],
  },
  {
    id: 'M27',
    what: 'openSuites: the check-suites read not bounded by the checks deadline',
    file: PIPELINE,
    edits: [['        say,\n        io,\n        deadline,\n      );', '        say,\n        io,\n      );']],
  },
  {
    id: 'M28',
    what: 'openSuites: the catch swallows every error, a transport failure and a stop included',
    file: PIPELINE,
    edits: [['      if (error instanceof TransportFailure || error instanceof RunStopping) throw error;\n', '']],
  },
  {
    id: 'M29',
    what: 'openSuites: the catch swallows a transport failure (only a stop is thrown on)',
    file: PIPELINE,
    edits: [['      if (error instanceof TransportFailure || error instanceof RunStopping) throw error;', '      if (error instanceof RunStopping) throw error;']],
  },
  {
    id: 'M30',
    what: 'openSuites: the catch swallows a stop (only a transport failure is thrown on)',
    file: PIPELINE,
    edits: [['      if (error instanceof TransportFailure || error instanceof RunStopping) throw error;', '      if (error instanceof TransportFailure) throw error;']],
  },
  {
    id: 'M31',
    what: 'openSuites: the argv carries --jq again (the pages passed through a filter)',
    file: PIPELINE,
    edits: [["            '--slurp',\n            `repos/${ctx.project.repo}/commits/${sha}/check-suites?per_page=100`,\n          ]),", "            '--slurp',\n            `repos/${ctx.project.repo}/commits/${sha}/check-suites?per_page=100`,\n            '--jq',\n            '.',\n          ]),"]],
  },
  {
    id: 'M32',
    what: 'openSuites: the argv without --slurp',
    file: PIPELINE,
    edits: [["            '--paginate',\n            '--slurp',\n", "            '--paginate',\n"]],
  },
  {
    id: 'M33',
    what: 'openSuites: pages may disagree on the total',
    file: PIPELINE,
    edits: [['        pages.every((page) => page.total_count === pages[0].total_count) &&\n', '']],
  },
  {
    id: 'M34',
    what: 'openSuites: the suites seen need not add up to the total',
    file: PIPELINE,
    edits: [['        pages.reduce((sum, page) => sum + page.check_suites.length, 0) === pages[0].total_count;', '        true;']],
  },
  {
    id: 'M35',
    what: 'openSuites: completed suites are not filtered out',
    file: PIPELINE,
    edits: [["        .filter((suite) => suite.status !== 'completed')\n", '']],
  },
  {
    id: 'M36',
    what: 'openSuites: the filter inverted (only completed suites are kept)',
    file: PIPELINE,
    edits: [["        .filter((suite) => suite.status !== 'completed')", "        .filter((suite) => suite.status === 'completed')"]],
  },
  {
    id: 'M37',
    what: 'openSuites: the run count need not be a number',
    file: PIPELINE,
    edits: [["open.every((s) => typeof s.app === 'string' && Number.isFinite(s.runs))", "open.every((s) => typeof s.app === 'string')"]],
  },
  {
    id: 'M38',
    what: 'openSuites: the app need not be text',
    file: PIPELINE,
    edits: [["open.every((s) => typeof s.app === 'string' && Number.isFinite(s.runs))", 'open.every((s) => Number.isFinite(s.runs))']],
  },
  {
    id: 'M39',
    what: 'openSuites: a suite with no app gets no "unknown app" name',
    file: PIPELINE,
    edits: [["          app: suite.app?.slug ?? 'unknown app',", '          app: suite.app?.slug as string,']],
  },
  {
    id: 'M40',
    what: 'openSuites: an answer with no page is not refused by the page count',
    file: PIPELINE,
    edits: [['        pages.length > 0 &&\n        pages.every(', '        pages.every(']],
  },
  {
    id: 'M41',
    what: 'openSuites: a read that is not whole is used all the same',
    file: PIPELINE,
    edits: [['      if (!whole) return null;\n', '      void whole;\n']],
  },
  {
    id: 'M42',
    what: 'openSuites: a suite whose app is null throws (no optional chaining)',
    file: PIPELINE,
    edits: [["          app: suite.app?.slug ?? 'unknown app',", "          app: (suite.app as { slug: string }).slug ?? 'unknown app',"]],
  },
  {
    id: 'M43',
    what: 'openSuites: only the first page is read for open suites',
    file: PIPELINE,
    edits: [['        .flatMap((page) => page.check_suites)', '        .slice(0, 1)\n        .flatMap((page) => page.check_suites)']],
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
