// mutants-v3.ts: run from the root of a SCRATCH checkout: `bun <path>/mutants-v3.ts`
//
// mutants-v2.ts brought to the code at 5db21a7: M01 to M20 keep their numbers and what they change
// (M08, M09, and M20 find the same lines under their new spelling, with the start time in the key
// and the fewer-checks rule in the first sighting); M21 to M30 are added for the start time and
// for a name that carries fewer checks than at the poll before.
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
    find: 'const key = `${name}\\u0000${c.detailsUrl || `#${place}`}\\u0000${started}`;',
    replace: 'const key = name;',
  },
  {
    id: 'M09',
    what: 'the first sighting is never remembered (always now)',
    find: 'const since = lostOne && !started ? now : (queuedSince.get(key) ?? now);',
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
    find: 'const key = `${name}\\u0000${c.detailsUrl || `#${place}`}\\u0000${started}`;',
    replace: "const key = `${name}\\u0000${c.detailsUrl || ''}\\u0000${started}`;",
  },
  {
    id: 'M21',
    what: 'the start time is left out of the key',
    find: 'const key = `${name}\\u0000${c.detailsUrl || `#${place}`}\\u0000${started}`;',
    replace: 'const key = `${name}\\u0000${c.detailsUrl || `#${place}`}`;',
  },
  {
    id: 'M22',
    what: 'the fewer-checks rule is removed (a first sighting is always read from the key)',
    find: 'const since = lostOne && !started ? now : (queuedSince.get(key) ?? now);',
    replace: 'const since = queuedSince.get(key) ?? now;',
  },
  {
    id: 'M23',
    what: 'the fewer-checks comparison is reversed (more checks than before, not fewer)',
    find: 'const lostOne = (count.get(name) ?? 0) < (listed.get(name) ?? 0);',
    replace: 'const lostOne = (count.get(name) ?? 0) > (listed.get(name) ?? 0);',
  },
  {
    id: 'M24',
    what: 'the count of checks per name is never remembered',
    find: '    listed = count;\n',
    replace: '',
  },
  {
    id: 'M25',
    what: 'the fewer-checks rule also resets a run that has a start time',
    find: 'const since = lostOne && !started ? now : (queuedSince.get(key) ?? now);',
    replace: 'const since = lostOne ? now : (queuedSince.get(key) ?? now);',
  },
  {
    id: 'M26',
    what: 'the year 1 start time counts as a start time',
    find: "return Number.isFinite(at) && at > 0 ? String(at) : '';",
    replace: "return Number.isFinite(at) ? String(at) : '';",
  },
  {
    id: 'M27',
    what: 'a start time of exactly 1970-01-01T00:00:00Z counts as one (> becomes >=)',
    find: "return Number.isFinite(at) && at > 0 ? String(at) : '';",
    replace: "return Number.isFinite(at) && at >= 0 ? String(at) : '';",
  },
  {
    id: 'M28',
    what: 'the fewer-checks rule fires when the count is the same (< becomes <=)',
    find: 'const lostOne = (count.get(name) ?? 0) < (listed.get(name) ?? 0);',
    replace: 'const lostOne = (count.get(name) ?? 0) <= (listed.get(name) ?? 0);',
  },
  {
    id: 'M29',
    what: 'the fewer-checks rule resets only a run with no details link',
    find: 'const since = lostOne && !started ? now : (queuedSince.get(key) ?? now);',
    replace: 'const since = lostOne && !started && !c.detailsUrl ? now : (queuedSince.get(key) ?? now);',
  },
  {
    id: 'M30',
    what: 'the count per name is of queued runs only, not of every check under the name',
    find: 'for (const c of rollup) count.set(nameOf(c), (count.get(nameOf(c)) ?? 0) + 1);',
    replace: "for (const c of rollup) if (c.status === 'QUEUED' && !c.conclusion) count.set(nameOf(c), (count.get(nameOf(c)) ?? 0) + 1);",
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
      env: { ...process.env, NO_COLOR: '1' },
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
