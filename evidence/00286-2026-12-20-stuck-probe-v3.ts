// stuck-probe-v3.ts: run from the root of a checkout: `bun <path>/stuck-probe-v3.ts`
//
// Scenarios 01 to 39 are stuck-probe-v2.ts unchanged, under the same numbers (01 to 24 are
// stuck-probe.ts). Scenarios 40 onward are added for the revision at 5db21a7: a replacement that
// changes only its start time, a name that carries fewer checks than at the poll before, and what
// counts as a start time.
//
// Calls the checkout's own `awaitGreenChecks` (skills/fix-github-issue/lib/pipeline.ts) once per
// scenario, with the tracker read answered from a schedule and a clock the script owns (a sleep
// advances the clock and returns at once). Nothing is read from GitHub and nothing sleeps.
// The same file runs unchanged at main and at the head, so the two outputs can be compared line by line.
//
// Per scenario it prints what the wait returned (null means "green, go on to merge"), how many
// minutes of the script's clock passed, and the first and last status line the wait said.
import { resolve } from 'node:path';

const { awaitGreenChecks } = await import(
  resolve(process.cwd(), 'skills/fix-github-issue/lib/pipeline.ts')
);

type Node = Record<string, string>;
const MIN = 60_000;
/** A check run with no conclusion yet, as the rollup shows it. */
const run = (name: string, status: string, id: number | null = 1): Node => ({
  name,
  status,
  conclusion: '',
  ...(id === null ? {} : { detailsUrl: `https://checks.example/runs/${id}` }),
});
const done = (name: string, conclusion: string, id = 1): Node => ({
  name,
  status: 'COMPLETED',
  conclusion,
  detailsUrl: `https://checks.example/runs/${id}`,
});
const GREEN = done('build', 'SUCCESS', 100);
const EXPECT = { sha: 'landing', required: ['build'] };

type Options = {
  timeout?: number;
  stuck?: number;
  checks?: 'required' | 'none';
  expect?: typeof EXPECT | undefined;
  head?: (clock: number) => string;
};
let count = 0;
async function scenario(
  title: string,
  schedule: (clock: number) => Node[],
  options: Options = {},
): Promise<void> {
  let clock = 0;
  const ctx = {
    project: { repo: 'o/r', baseBranch: 'main' },
    knobs: {
      checksTimeoutMinutes: options.timeout ?? 45,
      checks: options.checks ?? 'required',
      ...(options.stuck === undefined ? {} : { stuckCheckMinutes: options.stuck }),
    },
  };
  const io = {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    read: (argv: string[]) =>
      argv[1] === 'api'
        ? JSON.stringify([{ total_count: 0, check_suites: [] }])
        : JSON.stringify({
            headRefOid: options.head?.(clock) ?? 'landing',
            statusCheckRollup: schedule(clock),
          }),
  };
  const said: string[] = [];
  let outcome: string;
  try {
    const refusal = await awaitGreenChecks(
      ctx,
      1,
      (line: string) => said.push(line),
      'expect' in options ? options.expect : EXPECT,
      io,
    );
    outcome = refusal === null ? 'returned null (green)' : `returned: ${refusal}`;
  } catch (error) {
    outcome = `THREW ${(error as Error).message}`;
  }
  count += 1;
  const knobs = `checksTimeoutMinutes ${options.timeout ?? 45}, stuckCheckMinutes ${options.stuck ?? 'unset'}${options.checks ? `, checks '${options.checks}'` : ''}${'expect' in options && options.expect === undefined ? ', no expected head (the rehearsal form)' : ''}`;
  console.log(`\n[${String(count).padStart(2, '0')}] ${title}`);
  console.log(`     knobs: ${knobs}`);
  console.log(`     ${outcome}`);
  console.log(`     clock minutes passed: ${clock / MIN}`);
  console.log(`     status lines said: ${said.length}`);
  if (said.length > 0) console.log(`     first: ${said[0]}`);
  if (said.length > 1) console.log(`     last:  ${said[said.length - 1]}`);
}

console.log('stuck-probe: awaitGreenChecks over scheduled check lists, on a clock the script owns');

// --- the report: one third-party check queued and never started, everything else green
await scenario(
  'the report: build passed, deploy-preview queued and never started; a two hour timeout',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { timeout: 120 },
);
await scenario(
  'the same under the default 45 minute timeout',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
);
await scenario(
  'stuckCheckMinutes 5',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 5 },
);
await scenario(
  'stuckCheckMinutes 60, above the 45 minute timeout',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 60 },
);
await scenario(
  'stuckCheckMinutes 0.5 (thirty seconds)',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 0.5 },
);

// --- what is not called stuck
for (const status of ['IN_PROGRESS', 'WAITING', 'PENDING', 'REQUESTED']) {
  await scenario(
    `a check run whose status stays ${status}`,
    () => [GREEN, run('deploy-preview', status)],
    { stuck: 5, timeout: 20 },
  );
}
await scenario(
  'a commit status whose state stays PENDING',
  () => [GREEN, { context: 'deploy-preview', state: 'PENDING' }],
  { stuck: 5, timeout: 20 },
);
await scenario(
  'queued for 4 minutes, then in progress and never finishing',
  (clock) => [GREEN, run('deploy-preview', clock < 4 * MIN ? 'QUEUED' : 'IN_PROGRESS')],
  { stuck: 5, timeout: 20 },
);
await scenario(
  'queued for 4 minutes, in progress for 5, then passed',
  (clock) => [
    GREEN,
    clock < 4 * MIN
      ? run('deploy-preview', 'QUEUED')
      : clock < 9 * MIN
        ? run('deploy-preview', 'IN_PROGRESS')
        : done('deploy-preview', 'SUCCESS'),
  ],
  { stuck: 5, timeout: 120 },
);

// --- which run is which, from poll to poll
await scenario(
  'a rerun under a new details link at minute 4',
  (clock) => [GREEN, run('deploy-preview', 'QUEUED', clock < 4 * MIN ? 1 : 2)],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'a rerun at minute 4 whose provider reuses the same details link',
  () => [GREEN, run('deploy-preview', 'QUEUED', 1)],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'a queued check run with no details link',
  () => [GREEN, run('deploy-preview', 'QUEUED', null)],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'the queued run leaves the list for minutes 2 to 4, then is listed again under the same link',
  (clock) =>
    clock >= 2 * MIN && clock < 4 * MIN ? [GREEN] : [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 5, timeout: 120, expect: { sha: 'landing', required: ['build', 'deploy-preview'] } },
);
await scenario(
  'two queued check runs and one in progress',
  () => [run('build', 'IN_PROGRESS', 1), run('deploy-preview', 'QUEUED', 2), run('scan', 'QUEUED', 3)],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'one name twice: a passed run and a queued one',
  () => [GREEN, done('deploy-preview', 'SUCCESS', 7), run('deploy-preview', 'QUEUED', 8)],
  { stuck: 5, timeout: 20 },
);

// --- order against the other refusals and waits
await scenario(
  'a failed check beside a queued one',
  () => [done('build', 'FAILURE', 100), run('deploy-preview', 'QUEUED')],
  { stuck: 5 },
);
await scenario(
  'a check fails at minute 3 while another sits queued',
  (clock) => [
    clock < 3 * MIN ? run('build', 'IN_PROGRESS', 100) : done('build', 'FAILURE', 100),
    run('deploy-preview', 'QUEUED'),
  ],
  { stuck: 5 },
);
await scenario(
  'build still in progress at the threshold, passing at minute 8; deploy-preview queued throughout',
  (clock) => [
    clock < 8 * MIN ? run('build', 'IN_PROGRESS', 100) : GREEN,
    run('deploy-preview', 'QUEUED'),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'the pull request shows an older head for 10 minutes; deploy-preview queued throughout',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 5, timeout: 120, head: (clock) => (clock < 10 * MIN ? 'older' : 'landing') },
);
await scenario(
  "checks: 'none', and a queued check run on the head",
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 5, timeout: 20, checks: 'none' },
);
await scenario(
  'no expected head, and a queued check run',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 5, timeout: 20, expect: undefined },
);

// --- added in v2: how long, when it is under a minute
await scenario(
  'stuckCheckMinutes 0.5 under a two hour timeout (the committed case)',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 0.5, timeout: 120 },
);
await scenario(
  'stuckCheckMinutes 0.25 (fifteen seconds)',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 0.25 },
);
await scenario(
  'stuckCheckMinutes 0.75 (forty-five seconds)',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 0.75 },
);
await scenario(
  'stuckCheckMinutes 1',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 1 },
);
await scenario(
  'stuckCheckMinutes 1.5 (ninety seconds)',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 1.5 },
);
await scenario(
  'stuckCheckMinutes 0.001 (sixty milliseconds)',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 0.001 },
);
await scenario(
  'stuckCheckMinutes 0, a value the config load refuses, handed straight to the wait',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  { stuck: 0 },
);
await scenario(
  'stuckCheckMinutes 0.75; the pull request shows an older head from second 30 to second 45',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  {
    stuck: 0.75,
    head: (clock) => (clock >= 30_000 && clock < 45_000 ? 'older' : 'landing'),
  },
);
await scenario(
  'stuckCheckMinutes 0.5; two check runs queued',
  () => [GREEN, run('deploy-preview', 'QUEUED', 2), run('scan', 'QUEUED', 3)],
  { stuck: 0.5 },
);

// --- added in v2: which run is which
await scenario(
  'a rerun at minute 4 that keeps its name and details link; only startedAt differs',
  (clock) => [
    GREEN,
    { ...run('deploy-preview', 'QUEUED', 1), startedAt: clock < 4 * MIN ? '2026-01-01T00:00:00Z' : '2026-01-01T00:04:00Z' },
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'a rerun at minute 4 with no details link, in the same place; only startedAt differs',
  (clock) => [
    GREEN,
    { ...run('deploy-preview', 'QUEUED', null), startedAt: clock < 4 * MIN ? '2026-01-01T00:00:00Z' : '2026-01-01T00:04:00Z' },
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'no details links: a passed deploy-preview and a queued one trade places in the list at minute 4',
  (clock) => {
    const passed = { name: 'deploy-preview', status: 'COMPLETED', conclusion: 'SUCCESS' };
    const queued = run('deploy-preview', 'QUEUED', null);
    return clock < 4 * MIN ? [GREEN, passed, queued] : [GREEN, queued, passed];
  },
  { stuck: 5, timeout: 120 },
);
await scenario(
  'no details links: a second queued deploy-preview is listed from minute 3, and the first leaves the list at minute 4',
  (clock) => [
    GREEN,
    ...(clock < 4 * MIN ? [run('deploy-preview', 'QUEUED', null)] : []),
    ...(clock >= 3 * MIN ? [run('deploy-preview', 'QUEUED', null)] : []),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'queued for 2 minutes, in progress for 2, then queued again under the same details link',
  (clock) => [
    GREEN,
    run('deploy-preview', clock >= 2 * MIN && clock < 4 * MIN ? 'IN_PROGRESS' : 'QUEUED'),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'queued at the landing head for 1 minute; the pull request shows an older head for minutes 1 to 4; then the landing head again',
  () => [GREEN, run('deploy-preview', 'QUEUED')],
  {
    stuck: 5,
    timeout: 120,
    head: (clock) => (clock >= 1 * MIN && clock < 4 * MIN ? 'older' : 'landing'),
  },
);

// --- added in v3: a replacement that changes only its start time (the review's control)
const T0 = '2026-01-01T00:00:00Z';
const T4 = '2026-01-01T00:04:00Z';
const YEAR1 = '0001-01-01T00:00:00Z';
const at = (node: Node, startedAt: string): Node => ({ ...node, startedAt });
const bare = (status: string, conclusion = ''): Node => ({ name: 'deploy-preview', status, conclusion });
await scenario(
  'a replacement at minute 4 that keeps its name and details link, with a start time of its own, and passes at minute 6',
  (clock) => [
    GREEN,
    clock < 6 * MIN
      ? at(run('deploy-preview', 'QUEUED', 1), clock < 4 * MIN ? T0 : T4)
      : at(done('deploy-preview', 'SUCCESS', 1), T4),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'the same with no details link, in the same place',
  (clock) => [
    GREEN,
    clock < 6 * MIN
      ? at(run('deploy-preview', 'QUEUED', null), clock < 4 * MIN ? T0 : T4)
      : at(bare('COMPLETED', 'SUCCESS'), T4),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'the same under a new details link',
  (clock) => [
    GREEN,
    clock < 6 * MIN
      ? at(run('deploy-preview', 'QUEUED', clock < 4 * MIN ? 1 : 2), clock < 4 * MIN ? T0 : T4)
      : at(done('deploy-preview', 'SUCCESS', 2), T4),
  ],
  { stuck: 5, timeout: 120 },
);

// --- added in v3: a name that carries fewer checks than at the poll before
await scenario(
  'no details links, no start times: a second queued deploy-preview is listed from minute 3, the first leaves at minute 4, and the one left passes at minute 6',
  (clock) => [
    GREEN,
    ...(clock < 4 * MIN ? [bare('QUEUED')] : []),
    ...(clock >= 3 * MIN ? [clock < 6 * MIN ? bare('QUEUED') : bare('COMPLETED', 'SUCCESS')] : []),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'scenario 37 with the start time gh prints for a run that has none (year 1) on both runs',
  (clock) => [
    GREEN,
    ...(clock < 4 * MIN ? [at(bare('QUEUED'), YEAR1)] : []),
    ...(clock >= 3 * MIN ? [at(bare('QUEUED'), YEAR1)] : []),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'two queued deploy-preview runs with their own links and start times from the start; one leaves the list at minute 4',
  (clock) => [
    GREEN,
    ...(clock < 4 * MIN ? [at(run('deploy-preview', 'QUEUED', 1), T0)] : []),
    at(run('deploy-preview', 'QUEUED', 2), T0),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'a queued deploy-preview with its own link and no start time, beside a passed namesake that leaves the list at minute 4',
  (clock) => [
    GREEN,
    ...(clock < 4 * MIN ? [done('deploy-preview', 'SUCCESS', 7)] : []),
    run('deploy-preview', 'QUEUED', 8),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'no details links, both with start times: the first queued deploy-preview leaves at minute 4 and the second moves into its place',
  (clock) => [
    GREEN,
    ...(clock < 4 * MIN ? [at(bare('QUEUED'), T0)] : []),
    at(bare('QUEUED'), T4),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'no details links, no start times: two queued deploy-preview runs; the first starts in place at minute 2 and stays in progress',
  (clock) => [GREEN, bare(clock < 2 * MIN ? 'QUEUED' : 'IN_PROGRESS'), bare('QUEUED')],
  { stuck: 5, timeout: 20 },
);
await scenario(
  'another name loses a check at minute 4 (a second passed scan leaves); deploy-preview queued throughout, no link, no start time',
  (clock) => [
    GREEN,
    done('scan', 'SUCCESS', 5),
    ...(clock < 4 * MIN ? [done('scan', 'SUCCESS', 6)] : []),
    bare('QUEUED'),
  ],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'a passed namesake comes and goes on alternate polls; the queued deploy-preview has its own link and no start time',
  (clock) => [
    GREEN,
    ...(Math.floor(clock / 30_000) % 2 === 0 ? [done('deploy-preview', 'SUCCESS', 7)] : []),
    run('deploy-preview', 'QUEUED', 8),
  ],
  { stuck: 5, timeout: 20 },
);
await scenario(
  'the same, where the queued run carries a start time',
  (clock) => [
    GREEN,
    ...(Math.floor(clock / 30_000) % 2 === 0 ? [done('deploy-preview', 'SUCCESS', 7)] : []),
    at(run('deploy-preview', 'QUEUED', 8), T0),
  ],
  { stuck: 5, timeout: 20 },
);

// --- added in v3: what counts as a start time
await scenario(
  'one queued run whose start time is different on every poll',
  (clock) => [GREEN, at(run('deploy-preview', 'QUEUED', 1), new Date(1_767_225_600_000 + clock).toISOString())],
  { stuck: 5, timeout: 20 },
);
await scenario(
  'one queued run with no start time for 3 minutes, which then carries one',
  (clock) => [GREEN, clock < 3 * MIN ? run('deploy-preview', 'QUEUED', 1) : at(run('deploy-preview', 'QUEUED', 1), T0)],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'one queued run whose start time is year 1 for 3 minutes, and then a real time',
  (clock) => [GREEN, at(run('deploy-preview', 'QUEUED', 1), clock < 3 * MIN ? YEAR1 : T0)],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'one queued run whose start time is text the runtime reads as no date ("pending" until minute 4, "not yet" from then)',
  (clock) => [GREEN, at(run('deploy-preview', 'QUEUED', 1), clock < 4 * MIN ? 'pending' : 'not yet')],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'one queued run whose start time is no timestamp, but text the runtime reads as a date ("queued 4" until minute 4, "queued 5" from then)',
  (clock) => [GREEN, at(run('deploy-preview', 'QUEUED', 1), clock < 4 * MIN ? 'queued 4' : 'queued 5')],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'one queued run whose start time is 1970-01-01T00:00:00Z until minute 4 and 1969-12-31T23:59:59Z from then',
  (clock) => [GREEN, at(run('deploy-preview', 'QUEUED', 1), clock < 4 * MIN ? '1970-01-01T00:00:00Z' : '1969-12-31T23:59:59Z')],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'one queued run whose start time is the same instant written two ways (Z until minute 4, +00:00 from then)',
  (clock) => [GREEN, at(run('deploy-preview', 'QUEUED', 1), clock < 4 * MIN ? '2026-01-01T00:00:00Z' : '2026-01-01T00:00:00+00:00')],
  { stuck: 5, timeout: 120 },
);
await scenario(
  'scenario 39 with a start time: queued at the landing head for 1 minute; an older head for minutes 1 to 4; then the landing head again',
  () => [GREEN, at(run('deploy-preview', 'QUEUED'), T0)],
  {
    stuck: 5,
    timeout: 120,
    head: (clock) => (clock >= 1 * MIN && clock < 4 * MIN ? 'older' : 'landing'),
  },
);
await scenario(
  'the report with a start time: build passed, deploy-preview queued with one unchanging start time; knob unset, two hour timeout',
  () => [GREEN, at(run('deploy-preview', 'QUEUED'), T0)],
  { timeout: 120 },
);


console.log(`\nscenarios run: ${count}`);
