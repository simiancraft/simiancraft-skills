// mutants-v2.ts: run from the root of a SCRATCH checkout: `bun <path>/mutants-v2.ts`
//
// mutants.ts brought to the code at 516940e: M01 to M13 keep their numbers and what they change
// (M02 and M11 find the same expression under its new spelling, `sat`); M14 to M20 are added for
// the seconds form and for how a run with no details link is known.
//
// One edit at a time to skills/fix-github-issue/lib/pipeline.ts (find one exact text, replace it),
// then `bun test` on the two test files that exercise awaitGreenChecks, then the file is restored.
// A mutant is "caught" when a test fails, "survived" when every test passes, and "never ended" when
// the run is killed at 120 seconds. The file is edited in place: never run this in a checkout
// whose state matters.
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'skills/fix-github-issue/lib/pipeline.ts';
const TESTS = [
  'skills/fix-github-issue/lib/pipeline.checks.test.ts',
  'skills/burn-down-github-issues/lib/pressure.test.ts',
];
const original = readFileSync(FILE, 'utf8');

const MUTANTS: { id: string; what: string; find: string; replace: string }[] = [
  {
    id: 'M01',
    what: 'the stuck refusal is never returned',
    find: 'if (stuck.length > 0) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'M02',
    what: 'stuck only after more than the threshold (>= becomes >)',
    find: 'if (sat >= stuckAfterMs) {',
    replace: 'if (sat > stuckAfterMs) {',
  },
  {
    id: 'M03',
    what: 'the default is 45 minutes, not the constant',
    find: '(ctx.knobs.stuckCheckMinutes ?? DEFAULT_STUCK_CHECK_MINUTES) * 60_000',
    replace: '(ctx.knobs.stuckCheckMinutes ?? 45) * 60_000',
  },
  {
    id: 'M04',
    what: 'the knob is ignored; always the default',
    find: '(ctx.knobs.stuckCheckMinutes ?? DEFAULT_STUCK_CHECK_MINUTES) * 60_000',
    replace: 'DEFAULT_STUCK_CHECK_MINUTES * 60_000',
  },
  {
    id: 'M05',
    what: 'any unfinished status counts as queued (IN_PROGRESS, WAITING, PENDING too)',
    find: "if (c.status !== 'QUEUED' || c.conclusion) continue;",
    replace: "if (!RUNNING.has(c.status ?? '') || c.conclusion) continue;",
  },
  {
    id: 'M06',
    what: 'a commit status with state PENDING counts as queued',
    find: "if (c.status !== 'QUEUED' || c.conclusion) continue;",
    replace: "if ((c.status !== 'QUEUED' && c.state !== 'PENDING') || c.conclusion) continue;",
  },
  {
    id: 'M07',
    what: 'a QUEUED status is judged even when the node has a conclusion',
    find: "if (c.status !== 'QUEUED' || c.conclusion) continue;",
    replace: "if (c.status !== 'QUEUED') continue;",
  },
  {
    id: 'M08',
    what: 'runs are told apart by name only (the details link is left out of the key)',
    find: 'const key = `${name}\\u0000${c.detailsUrl || `#${place}`}`;',
    replace: 'const key = name;',
  },
  {
    id: 'M09',
    what: 'the first sighting is never remembered (always now)',
    find: 'const since = queuedSince.get(key) ?? now;',
    replace: 'const since = now;',
  },
  {
    id: 'M10',
    what: 'a run that started or left the head is never forgotten',
    find: '    queuedSince = seen;\n',
    replace: '    for (const [k, v] of seen) queuedSince.set(k, v);\n',
  },
  {
    id: 'M11',
    what: 'elapsed minutes rounded up, not down',
    find: 'Math.floor(sat / 60_000)',
    replace: 'Math.ceil((sat + 1) / 60_000)',
  },
  {
    id: 'M12',
    what: 'the stuck refusal comes before the failed-checks refusal',
    find: "    const failed = rollup.filter((c) => classify(c) === 'failed');\n    if (failed.length > 0) {",
    replace:
      "    const early = stuckInQueue(rollup);\n    if (early.length > 0) return `check(s) stuck in queued: ${early.join(', ')}`;\n    const failed = rollup.filter((c) => classify(c) === 'failed');\n    if (failed.length > 0) {",
  },
  {
    id: 'M13',
    what: 'the refusal leaves out the check names',
    find: 'never started while this landing watched: ${stuck.join(\', \')};',
    replace: 'never started while this landing watched;',
  },
  {
    id: 'M14',
    what: 'a time under a minute is given in minutes (the seconds form is never used)',
    find: 'sat < 60_000',
    replace: 'sat < 0',
  },
  {
    id: 'M15',
    what: 'every time is given in seconds (the minutes form is never used)',
    find: 'sat < 60_000',
    replace: 'sat < Number.POSITIVE_INFINITY',
  },
  {
    id: 'M16',
    what: 'exactly sixty seconds is given as 60 seconds (< becomes <=)',
    find: 'sat < 60_000',
    replace: 'sat <= 60_000',
  },
  {
    id: 'M17',
    what: 'seconds are counted in tenths',
    find: 'Math.floor(sat / 1000)',
    replace: 'Math.floor(sat / 100)',
  },
  {
    id: 'M18',
    what: 'seconds rounded up, not down',
    find: 'Math.floor(sat / 1000)',
    replace: 'Math.ceil((sat + 1) / 1000)',
  },
  {
    id: 'M19',
    what: 'the seconds form carries the word minutes',
    find: '${Math.floor(sat / 1000)} seconds`',
    replace: '${Math.floor(sat / 1000)} minutes`',
  },
  {
    id: 'M20',
    what: 'a run with no details link is known by its name alone (its place is left out of the key)',
    find: 'const key = `${name}\\u0000${c.detailsUrl || `#${place}`}`;',
    replace: "const key = `${name}\\u0000${c.detailsUrl || ''}`;",
  },
];

const only = process.env.ONLY?.split(',');
const tally = { caught: 0, survived: 0, 'never ended': 0, 'not applied': 0 };
console.log(`mutants: ${FILE}, tests: ${TESTS.join(' ')}`);
try {
  for (const m of MUTANTS) {
    if (only && !only.includes(m.id)) continue;
    const at = original.indexOf(m.find);
    if (at < 0 || original.indexOf(m.find, at + 1) >= 0) {
      tally['not applied'] += 1;
      console.log(`${m.id}  not applied (text found ${at < 0 ? 0 : 'more than 1'} times)  ${m.what}`);
      continue;
    }
    writeFileSync(FILE, original.replace(m.find, m.replace));
    const run = Bun.spawnSync(['timeout', '-s', 'KILL', '120', 'bun', 'test', ...TESTS], {
      env: { ...process.env, NO_COLOR: '1', CLAUDECODE: '' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const out = `${run.stdout.toString()}${run.stderr.toString()}`;
    const failed = [...new Set(out.split('\n').filter((line) => line.startsWith('(fail)')))].map(
      (line) => line.replace(/ \[[0-9.]+ms\]$/, ''),
    );
    const verdict =
      run.exitCode === 0 ? 'survived' : run.exitCode === null || run.exitCode === 137 ? 'never ended' : 'caught';
    tally[verdict] += 1;
    console.log(`${m.id}  ${verdict}  ${m.what}`);
    for (const line of failed) console.log(`       ${line}`);
    if (verdict === 'caught' && failed.length === 0) {
      console.log(`       no (fail) line; last output: ${out.trim().split('\n').slice(-3).join(' | ')}`);
    }
  }
} finally {
  writeFileSync(FILE, original);
}
console.log(
  `\ncaught ${tally.caught}, survived ${tally.survived}, never ended ${tally['never ended']}, not applied ${tally['not applied']}`,
);
