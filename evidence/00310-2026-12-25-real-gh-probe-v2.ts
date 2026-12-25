// real-gh-probe-v2.ts: the checkout's shell, with nothing replaced, over the real `gh` binary and
// the stand-in server (gh-rate-server.ts). Started by real-gh-run.sh, which sets PROOF_DIR (the
// server's mode file and request log live there) and points `gh` at the server's Unix socket.
//
//   cd <checkout> && PROOF_DIR=<dir> bun <path to this file>
//
// Part 1 runs `gh` itself and prints its exit status and stderr: the text the shell classifies.
// Part 2 gives the same commands to the checkout's synchronous `sh`, `api`, and `mutate`.
// Part 3 (skipped where the checkout does not export them) gives them to `ghWaiting`,
// `apiWaiting`, and `mutateWaiting` with the wait on a counted clock (`ctx.sleep`), so 180 s of
// waiting takes no time. Every `gh` in parts 2 and 3 is a real process making a real HTTP request.
// v2 adds part 4 after the scenes of the first version, which are unchanged: a stop begun two
// promise continuations after a wait ends, which is after the wait's own last read of the stop and
// before the command is asked again.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.PROOF_DIR as string;
const shell = await import(join(process.cwd(), 'skills/fix-github-issue/lib/shell.ts'));

const mode = (words: string) => {
  writeFileSync(join(dir, 'mode'), `${words}\n`);
  appendFileSync(join(dir, 'req.log'), `# mode: ${words}\n`);
};
/** What the server logged since the last `mode`, as `<answers given> [+ <lookups> lookups]`. */
const served = (): string => {
  const log = readFileSync(join(dir, 'req.log'), 'utf8').trimEnd().split('\n');
  const since = log.slice(log.findLastIndex((line) => line.startsWith('# mode')) + 1);
  const answers = since.filter((line) => !line.startsWith('lookup')).map((l) => l.split(' ')[0]);
  const lookups = since.length - answers.length;
  return `server answered ${answers.length} [${answers.join(', ')}]${lookups ? ` and ${lookups} issue lookups` : ''}`;
};

let clock = 0;
let at: { ms: number; act: () => void } | undefined;
const lines: string[] = [];
const ctx = {
  project: { repo: 'o/r' },
  repoRoot: process.cwd(),
  dryRun: false,
  dryRunLog: [],
  log: (line: string) => lines.push(line),
  sleep: async (ms: number) => {
    clock += ms;
    if (at && clock >= at.ms) {
      at.act();
      at = undefined;
    }
  },
};
const describe = (error: unknown): string => {
  const e = error as Error;
  const last = e.message.trim().split('\n').at(-1) ?? '';
  return `threw ${e.constructor.name}${e.cause ? ` (cause ${(e.cause as Error).constructor.name})` : ''}: ${last.length > 150 ? `${last.slice(0, 150)}...` : last}`;
};

const VIEW = ['issue', 'view', '7', '--json', 'labels'];
const COMMENT = ['issue', 'comment', '7', '--body', 'coded'];
const LABELS = 'repos/{repo}/issues/7/labels';
/** A comment whose own text quotes two of the refusals: the command line must not be what is read. */
const QUOTING = [
  'issue',
  'comment',
  '7',
  '--body',
  'GitHub answered: API rate limit exceeded; secondary rate limit',
];

console.log('== 1. what the real gh prints ==');
const raw: Array<[string, string[]]> = [
  ['secondary', ['api', 'repos/o/r/issues/7/labels']],
  ['primary', ['api', 'repos/o/r/issues/7/labels']],
  ['primary-429', ['api', 'repos/o/r/issues/7/labels']],
  ['secondary', ['label', 'create', 'x', '-R', 'o/r']],
  ['secondary', [...VIEW, '-R', 'o/r']],
  ['graphql-primary', [...VIEW, '-R', 'o/r']],
  ['comment-quick', [...COMMENT, '-R', 'o/r']],
  ['comment-secondary', [...COMMENT, '-R', 'o/r']],
  ['notfound', [...VIEW, '-R', 'o/r']],
];
for (const [words, args] of raw) {
  mode(words);
  const proc = Bun.spawnSync(['gh', ...args], { stderr: 'pipe' });
  console.log(`[${words}] gh ${args.join(' ')}\n    exit ${proc.exitCode}`);
  for (const line of proc.stderr.toString().trim().split('\n')) console.log(`    stderr: ${line}`);
  console.log(
    `    rateLimitedIn(stderr): ${shell.rateLimitedIn ? shell.rateLimitedIn(proc.stderr.toString()) : 'not exported at this commit'}`,
  );
}

console.log('\n== 2. the synchronous shell over the real gh ==');
const sync: Array<[string, string, () => unknown]> = [
  ['secondary', `api ${LABELS}`, () => shell.api(ctx, LABELS)],
  ['primary', `api ${LABELS}`, () => shell.api(ctx, LABELS)],
  ['primary-429', `api ${LABELS}`, () => shell.api(ctx, LABELS)],
  ['secondary', 'sh gh label create x', () => shell.sh(ctx, ['gh', 'label', 'create', 'x'])],
  ['secondary', `sh gh ${VIEW.join(' ')}`, () => shell.sh(ctx, ['gh', ...VIEW])],
  ['graphql-primary', `sh gh ${VIEW.join(' ')}`, () => shell.sh(ctx, ['gh', ...VIEW])],
  [
    'comment-quick',
    `mutate gh ${COMMENT.join(' ')}`,
    () => shell.mutate(ctx, 'announce', ['gh', ...COMMENT]),
  ],
  [
    'comment-secondary',
    `mutate gh ${COMMENT.join(' ')}`,
    () => shell.mutate(ctx, 'announce', ['gh', ...COMMENT]),
  ],
  ['notfound', `sh gh ${VIEW.join(' ')}`, () => shell.sh(ctx, ['gh', ...VIEW])],
  [
    'notfound',
    `mutate gh ${QUOTING.join(' ')}`,
    () => shell.mutate(ctx, 'announce', ['gh', ...QUOTING]),
  ],
  ['ok', `api ${LABELS}`, () => shell.api(ctx, LABELS)],
];
for (const [words, label, act] of sync) {
  mode(words);
  const began = Date.now();
  let outcome: string;
  try {
    outcome = `returned ${JSON.stringify(act())}`;
  } catch (error) {
    outcome = describe(error);
  }
  const seconds = (Date.now() - began) / 1000;
  console.log(
    `[${words}] ${label}\n    ${outcome}\n    ${served()}; took ${seconds < 1.5 ? 'under 1.5 s' : `${seconds.toFixed(1)} s`}`,
  );
}

if (!shell.ghWaiting) {
  console.log('\n== 3. skipped: this checkout exports no ghWaiting, apiWaiting, or mutateWaiting ==');
  process.exit(0);
}

console.log('\n== 3. the awaitable entry points over the real gh, waits on a counted clock ==');
async function scene(
  words: string,
  label: string,
  act: () => Promise<unknown>,
  stopAt?: number,
  stop: () => void = shell.beginStop,
) {
  mode(words);
  clock = 0;
  lines.length = 0;
  at = stopAt === undefined ? undefined : { ms: stopAt, act: stop };
  let outcome: string;
  try {
    outcome = `returned ${JSON.stringify(await act())}`;
  } catch (error) {
    outcome = describe(error);
  }
  console.log(`[${words}] ${label}\n    ${outcome}\n    ${served()}; waited ${clock} ms on the clock`);
  for (const line of lines)
    console.log(`    log: ${line.length > 130 ? `${line.slice(0, 130)}...` : line}`);
  shell.resetStop();
}
await scene('secondary secondary ok', `apiWaiting ${LABELS}`, () => shell.apiWaiting(ctx, LABELS));
await scene('primary', `apiWaiting ${LABELS}`, () => shell.apiWaiting(ctx, LABELS));
await scene('primary-429 ok', `apiWaiting ${LABELS}`, () => shell.apiWaiting(ctx, LABELS));
await scene('graphql-primary graphql-primary ok', `ghWaiting ${VIEW.join(' ')}`, () =>
  shell.ghWaiting(ctx, VIEW),
);
await scene('secondary', 'ghWaiting label create x', () =>
  shell.ghWaiting(ctx, ['label', 'create', 'x']),
);
await scene(
  'comment-quick comment-quick comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')}`,
  () => shell.mutateWaiting(ctx, 'announce 7 coded', ['gh', ...COMMENT]),
);
await scene('comment-quick', `mutateWaiting gh ${COMMENT.join(' ')}`, () =>
  shell.mutateWaiting(ctx, 'announce 7 coded', ['gh', ...COMMENT]),
);
await scene('comment-secondary comment-ok', `mutateWaiting gh ${COMMENT.join(' ')}`, () =>
  shell.mutateWaiting(ctx, 'announce 7 coded', ['gh', ...COMMENT]),
);
await scene('notfound', `ghWaiting ${VIEW.join(' ')}`, () => shell.ghWaiting(ctx, VIEW));
await scene('notfound', `mutateWaiting gh ${QUOTING.join(' ')}`, () =>
  shell.mutateWaiting(ctx, 'announce 7 coded', ['gh', ...QUOTING]),
);
await scene('graphql-primary notfound', `ghWaiting ${VIEW.join(' ')}`, () =>
  shell.ghWaiting(ctx, VIEW),
);
await scene(
  'secondary',
  `apiWaiting ${LABELS}, the run signalled 30 s into the first wait`,
  () => shell.apiWaiting(ctx, LABELS),
  30_000,
);
await scene(
  'comment-quick',
  `mutateWaiting gh ${COMMENT.join(' ')}, the run signalled 90 s in (30 s into the second wait)`,
  () => shell.mutateWaiting(ctx, 'announce 7 coded', ['gh', ...COMMENT]),
  90_000,
);
shell.beginStop();
await scene(
  'comment-quick',
  `mutateWaiting gh ${COMMENT.join(' ')} with whileStopping, the run already stopping`,
  () =>
    shell.mutateWaiting(ctx, 'release 7', ['gh', ...COMMENT], {
      whileStopping: true,
    }),
);
shell.beginStop();
await scene(
  'comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')} without whileStopping, the run already stopping`,
  () => shell.mutateWaiting(ctx, 'announce 7 coded', ['gh', ...COMMENT]),
);

console.log('\n== 4. a stop begun between the end of a wait and the ask that follows it ==');
/** Two promise continuations on from the sleep that ends the wait. */
const inTheGap = () => queueMicrotask(() => queueMicrotask(shell.beginStop));
await scene(
  'comment-quick comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')} with whileStopping, the stop begun as the first wait ends`,
  () => shell.mutateWaiting(ctx, 'release 7', ['gh', ...COMMENT], { whileStopping: true }),
  60_000,
  inTheGap,
);
await scene(
  'comment-quick comment-quick comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')} with whileStopping, the stop begun as the second wait ends`,
  () => shell.mutateWaiting(ctx, 'release 7', ['gh', ...COMMENT], { whileStopping: true }),
  180_000,
  inTheGap,
);
await scene(
  'comment-quick comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')} inside finishDespiteStop, the stop begun as the first wait ends`,
  () =>
    shell.finishDespiteStop(() => shell.mutateWaiting(ctx, 'record 7', ['gh', ...COMMENT])),
  60_000,
  inTheGap,
);
// The server counts from one again only when the words change, so no two scenes in a row share them.
await scene(
  'secondary ok',
  `apiWaiting ${LABELS}, the stop begun as the first wait ends`,
  () => shell.apiWaiting(ctx, LABELS),
  60_000,
  inTheGap,
);
await scene(
  'comment-quick comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')}, the stop begun as the first wait ends`,
  () => shell.mutateWaiting(ctx, 'announce 7 coded', ['gh', ...COMMENT]),
  60_000,
  inTheGap,
);
await scene(
  'graphql-primary graphql-primary ok',
  `ghWaiting ${VIEW.join(' ')}, the stop begun as the second wait ends`,
  () => shell.ghWaiting(ctx, VIEW),
  180_000,
  inTheGap,
);
// The first write under a stop is still made: a release, and a record inside finishDespiteStop.
shell.beginStop();
await scene(
  'comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')} with whileStopping, the run already stopping, not refused`,
  () => shell.mutateWaiting(ctx, 'release 7', ['gh', ...COMMENT], { whileStopping: true }),
);
shell.beginStop();
await scene(
  'comment-ok',
  `mutateWaiting gh ${COMMENT.join(' ')} inside finishDespiteStop, the run already stopping, not refused`,
  () =>
    shell.finishDespiteStop(() => shell.mutateWaiting(ctx, 'record 7', ['gh', ...COMMENT])),
);
