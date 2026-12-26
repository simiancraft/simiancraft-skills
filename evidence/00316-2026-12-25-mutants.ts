/**
 * Mutation pass for the --concurrency override of the burn-down driver (pull request 316, issue 148).
 *
 *   bun 00316-2026-12-25-mutants.ts <checkout>                      every edit, against the two focused test files
 *   bun 00316-2026-12-25-mutants.ts <checkout> --whole-suite a,b,c  the named edits, against the whole suite
 *
 * Each edit is one find-and-replace in skills/burn-down-github-issues/loop.ts of <checkout>. The
 * text to find must occur exactly once in the file as committed, or the edit is reported as
 * `not applied` and nothing is run. After the run the file is written back from the text read at
 * the start, and `git status --porcelain` is printed at the end, which must be empty. Use a scratch
 * checkout: a killed run can leave an edit in place.
 *
 * Verdicts: `caught` (at least one test failed), `passed` (no test failed: the edit survives),
 * `never ended` (killed at the time limit), `not applied`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const checkout = realpathSync(process.argv[2] ?? '.');
const wholeSuiteAt = process.argv.indexOf('--whole-suite');
const wholeSuite = wholeSuiteAt > 0 ? (process.argv[wholeSuiteAt + 1] ?? '').split(',') : null;

const LOOP = 'skills/burn-down-github-issues/loop.ts';
const FOCUSED = [
  'skills/burn-down-github-issues/loop.source.test.ts',
  'skills/fix-github-issue/lib/cli.drivers.test.ts',
];

type Edit = { id: string; what: string; find: string; replace: string };

/** The three lines that open the parse, and the lines that close it. */
const OPENS =
  "  const raw = opt('concurrency');\n  if (raw === undefined) return CONFIG.concurrency;\n  const parsed = Number(raw);\n";
const REFUSES =
  "  if (!Number.isInteger(parsed) || parsed <= 0) {\n    console.error(`--concurrency expects a positive integer, got '${raw}'`);\n    process.exit(1);\n  }\n  return parsed;\n})();\nconst CLOSURE_PROBE";
const opens = (from: string, to: string) => OPENS.replace(from, () => to);
const refuses = (from: string, to: string) => REFUSES.replace(from, () => to);

const edits: Edit[] = [
  {
    id: 'a',
    what: 'the resume of stranded lanes is sized by the config, not the flag',
    find: 'await resumeStranded(ctx, stranded, CONCURRENCY, MAX_POINTS);',
    replace: 'await resumeStranded(ctx, stranded, CONFIG.concurrency, MAX_POINTS);',
  },
  {
    id: 'b',
    what: 'the resume of pull requests with no driver is sized by the config, not the flag',
    find: 'await pool(resumable, CONCURRENCY, resumePull,',
    replace: 'await pool(resumable, CONFIG.concurrency, resumePull,',
  },
  {
    id: 'c',
    what: 'the work on Ready issues is sized by the config, not the flag',
    find: '    first,\n    CONCURRENCY,\n',
    replace: '    first,\n    CONFIG.concurrency,\n',
  },
  {
    id: 'd',
    what: 'the "N at a time" line reports the config, not the flag',
    find: 'Math.min(CONCURRENCY, first.length)} at a time',
    replace: 'Math.min(CONFIG.concurrency, first.length)} at a time',
  },
  {
    id: 'e',
    what: 'the work on Ready issues takes one more lane than asked',
    find: '    first,\n    CONCURRENCY,\n',
    replace: '    first,\n    CONCURRENCY + 1,\n',
  },
  {
    id: 'f',
    what: 'the "N at a time" line is not capped by the number of issues',
    find: 'Math.min(CONCURRENCY, first.length)} at a time',
    replace: 'CONCURRENCY} at a time',
  },
  {
    id: 'g',
    what: 'the appraisers follow the flag too',
    find: '      toAppraise,\n      CONFIG.appraiserConcurrency,\n',
    replace: '      toAppraise,\n      CONCURRENCY,\n',
  },
  {
    id: 'h',
    what: 'the parse accepts 0',
    find: REFUSES,
    replace: refuses('parsed <= 0', 'parsed < 0'),
  },
  {
    id: 'i',
    what: 'the parse does not ask for a whole number',
    find: REFUSES,
    replace: refuses('!Number.isInteger(parsed) || parsed <= 0', 'parsed <= 0'),
  },
  {
    id: 'j',
    what: 'the parse asks only for a finite number (1.5 is taken)',
    find: REFUSES,
    replace: refuses('!Number.isInteger(parsed)', '!Number.isFinite(parsed)'),
  },
  {
    id: 'k',
    what: 'a refused value exits 0',
    find: REFUSES,
    replace: refuses('process.exit(1);', 'process.exit(0);'),
  },
  {
    id: 'l',
    what: 'a refused value exits 2',
    find: REFUSES,
    replace: refuses('process.exit(1);', 'process.exit(2);'),
  },
  {
    id: 'm',
    what: 'a refused value is reported and the run goes on with it',
    find: REFUSES,
    replace: refuses('    process.exit(1);\n', ''),
  },
  {
    id: 'n',
    what: 'the refusal names no value',
    find: REFUSES,
    replace: refuses(", got '${raw}'", ''),
  },
  {
    id: 'o',
    what: 'the parsed value is dropped (the config is always used)',
    find: REFUSES,
    replace: refuses('  return parsed;\n', '  return CONFIG.concurrency;\n'),
  },
  {
    id: 'p',
    what: 'the flag can only lower the config, never raise it',
    find: REFUSES,
    replace: refuses('  return parsed;\n', '  return Math.min(parsed, CONFIG.concurrency);\n'),
  },
  {
    id: 'q',
    what: 'the value is read from another option (--limit)',
    find: OPENS,
    replace: opens("opt('concurrency')", "opt('limit')"),
  },
  {
    id: 'r',
    what: 'an absent flag falls back to the constant 2, not the config',
    find: OPENS,
    replace: opens('return CONFIG.concurrency;', 'return 2;'),
  },
  {
    id: 's',
    what: 'an absent flag falls back to the appraiser setting',
    find: OPENS,
    replace: opens('return CONFIG.concurrency;', 'return CONFIG.appraiserConcurrency;'),
  },
  {
    id: 't',
    what: 'the value is parsed by its leading digits (1.5 is 1, 3abc is 3)',
    find: OPENS,
    replace: opens('Number(raw)', 'Number.parseInt(raw, 10)'),
  },
  {
    id: 'u',
    what: 'the sign of the value is dropped (-1 is 1)',
    find: OPENS,
    replace: opens('Number(raw)', 'Math.abs(Number(raw))'),
  },
  {
    id: 'v',
    what: 'the option is not in the list of known options',
    find: "    'appraise-limit',\n    'concurrency',\n",
    replace: "    'appraise-limit',\n",
  },
  {
    id: 'w',
    what: 'the usage does not name the option',
    find: "  --concurrency <n>       work at most n issues at once, one worktree each (default: the config's)\n",
    replace: '',
  },
  {
    id: 'x',
    what: 'the usage names the option without its value',
    find: '  --concurrency <n>       work at most',
    replace: '  --concurrency           work at most',
  },
];

const redact = (text: string) => text.split(checkout).join('<checkout>');
const sh = (cmd: string, args: string[]) =>
  spawnSync(cmd, args, { cwd: checkout, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

console.log(
  wholeSuite
    ? `# Mutation pass, whole suite, for the edits: ${wholeSuite.join(', ')}`
    : '# Mutation pass over the two focused test files',
);
console.log(`# commit checked out: ${sh('git', ['rev-parse', 'HEAD']).stdout.trim()}`);
console.log(`# bun ${Bun.version}; captured ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}`);
console.log("# the checkout's absolute path is printed as <checkout>");
console.log(
  wholeSuite
    ? `# each edit: one find-and-replace in ${LOOP}, then \`bun test\` (time limit 600 s), then the file restored`
    : `# each edit: one find-and-replace in ${LOOP}, then \`bun test ${FOCUSED.join(' ')}\` (time limit 60 s), then the file restored`,
);
console.log('');

const tally = { caught: 0, passed: 0, 'never ended': 0, 'not applied': 0 };
const survivors: string[] = [];
const path = join(checkout, LOOP);

for (const edit of edits) {
  if (wholeSuite && !wholeSuite.includes(edit.id)) continue;
  const original = readFileSync(path, 'utf8');
  const count = original.split(edit.find).length - 1;
  const label = `${edit.id.padEnd(3)} ${edit.what}`;
  if (count !== 1 || edit.find === edit.replace) {
    tally['not applied'] += 1;
    console.log(`${label}\n    not applied: the text to find occurs ${count} time(s)\n`);
    continue;
  }
  let verdict: keyof typeof tally;
  let detail = '';
  try {
    writeFileSync(path, original.replace(edit.find, () => edit.replace));
    const limit = wholeSuite ? '600' : '60';
    const run = sh('timeout', ['-s', 'KILL', limit, 'bun', 'test', ...(wholeSuite ? [] : FOCUSED)]);
    const out = `${run.stdout}\n${run.stderr}`;
    const pass = /^\s*(\d+) pass$/m.exec(out)?.[1] ?? '?';
    const fail = /^\s*(\d+) fail$/m.exec(out)?.[1] ?? '?';
    const errors = /^\s*(\d+) errors?$/m.exec(out)?.[1];
    const failing = [...new Set([...out.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((m) => m[1]))];
    if (run.signal === 'SIGKILL' || run.status === 137) {
      verdict = 'never ended';
      detail = `killed at ${limit} s`;
    } else if (run.status === 0 && fail === '0') {
      verdict = 'passed';
      detail = `${pass} pass, 0 fail`;
    } else {
      verdict = 'caught';
      detail = `${pass} pass, ${fail} fail${errors ? `, ${errors} error(s) outside a test` : ''}; failing:${failing.length ? failing.map((name) => `\n      ${name}`).join('') : ' (no test title; see the error)'}`;
      if (!failing.length) detail += `\n    ${redact(out).trim().split('\n').slice(0, 6).join('\n    ')}`;
    }
  } finally {
    writeFileSync(path, original);
  }
  tally[verdict] += 1;
  if (verdict !== 'caught') survivors.push(edit.id);
  console.log(`${label}\n    ${verdict}: ${detail}\n`);
}

console.log(
  `tally: ${tally.caught} caught, ${tally.passed} passed, ${tally['never ended']} never ended, ${tally['not applied']} not applied` +
    (survivors.length ? `; not caught: ${survivors.join(', ')}` : ''),
);
const status = sh('git', ['status', '--porcelain']).stdout;
console.log(`$ git status --porcelain\n${status}[${status.trim() === '' ? 'empty: every file is restored' : 'NOT EMPTY'}]`);
