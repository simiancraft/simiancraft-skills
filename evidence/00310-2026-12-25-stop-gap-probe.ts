// stop-gap-probe.ts: how soon after a rate-limit wait ends a stop may begin and still find the
// refused command asked again, at whatever commit the current directory is a checkout of. Run it
// unchanged in a checkout of each commit to compare:
//
//   cd <checkout> && bun <path to this file>
//
// It imports skills/fix-github-issue/lib/shell.ts from the current directory and replaces
// Bun.spawnSync for `gh` alone (no process is started): `gh` is refused for rate a set number of
// times and then answers. The wait runs on a counted clock given as `ctx.sleep`, so no time
// passes. In each scene the stop is begun when that clock reaches the end of a wait, either
// directly inside the sleep that ends it (0 continuations later), or N promise continuations
// later (N nested queueMicrotask calls), or on the next timer turn (setTimeout 0, which is where
// a signal handler runs). At every ask the probe records whether the stop had already begun.
// Nothing is written anywhere and nothing reaches GitHub.
import { join } from 'node:path';

const shell = await import(join(process.cwd(), 'skills/fix-github-issue/lib/shell.ts'));

const REFUSAL = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)';
let refusals = 0;
let stopAtAsk: boolean[] = [];
const realSpawn = Bun.spawnSync.bind(Bun) as (...args: unknown[]) => unknown;
(Bun as unknown as { spawnSync: unknown }).spawnSync = (...args: unknown[]) => {
  const first = args[0] as { cmd: string[] } | string[];
  const argv = Array.isArray(first) ? first : first.cmd;
  if (argv[0] !== 'gh') return realSpawn(...args);
  stopAtAsk.push(shell.isStopping());
  return stopAtAsk.length <= refusals
    ? { exitCode: 1, stdout: Buffer.from(''), stderr: Buffer.from(REFUSAL) }
    : { exitCode: 0, stdout: Buffer.from('done\n'), stderr: Buffer.from('') };
};

let clock = 0;
let due: { ms: number; act: () => void } | undefined;
const ctx = {
  project: { repo: 'o/r' },
  repoRoot: process.cwd(),
  dryRun: false,
  dryRunLog: [],
  log: () => {},
  sleep: async (ms: number) => {
    clock += ms;
    if (due && clock >= due.ms) {
      const { act } = due;
      due = undefined;
      act();
    }
  },
};

/** `beginStop`, `depth` promise continuations from now; 'timer' is the next timer turn. */
const later = (depth: number | 'timer') => (): void => {
  if (depth === 'timer') {
    setTimeout(shell.beginStop, 0);
    return;
  }
  let act: () => void = shell.beginStop;
  for (let i = 0; i < depth; i++) {
    const inner = act;
    act = () => queueMicrotask(inner);
  }
  act();
};

const COMMENT = ['gh', 'issue', 'comment', '7', '--body', 'coded'];
const ENTRIES: Array<[string, () => Promise<unknown>]> = [
  ['ghWaiting issue view 7', () => shell.ghWaiting(ctx, ['issue', 'view', '7'])],
  ['apiWaiting repos/{repo}/issues/7', () => shell.apiWaiting(ctx, 'repos/{repo}/issues/7')],
  ['mutateWaiting gh issue comment 7', () => shell.mutateWaiting(ctx, 'announce 7', COMMENT)],
  [
    'mutateWaiting gh issue comment 7 with whileStopping',
    () => shell.mutateWaiting(ctx, 'release 7', COMMENT, { whileStopping: true }),
  ],
  [
    'mutateWaiting gh issue comment 7 inside finishDespiteStop',
    () => shell.finishDespiteStop(() => shell.mutateWaiting(ctx, 'record 7', COMMENT)),
  ],
];
const WAIT_ENDS: Array<[number, number]> = [
  [60_000, 1],
  [180_000, 2],
];
const DEPTHS: Array<number | 'timer'> = [0, 1, 2, 3, 4, 5, 6, 'timer'];

let scenes = 0;
let underStop = 0;
for (const [label, act] of ENTRIES) {
  for (const [end, refused] of WAIT_ENDS) {
    console.log(
      `== ${label}; refused ${refused} time${refused === 1 ? '' : 's'}, then answered; the stop begun as the clock reaches ${end} ms ==`,
    );
    for (const depth of DEPTHS) {
      refusals = refused;
      stopAtAsk = [];
      clock = 0;
      due = { ms: end, act: later(depth) };
      let outcome: string;
      try {
        outcome = `returned ${JSON.stringify(await act())}`;
      } catch (error) {
        const e = error as Error;
        outcome = `threw ${e.constructor.name}: ${e.message.trim().split('\n').at(-1)}`;
      }
      // Let a stop scheduled for a later turn arrive before the next scene starts.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const when = depth === 'timer' ? 'the next timer turn' : `${depth} continuations later`;
      const asked = stopAtAsk.map((begun) => (begun ? 'yes' : 'no')).join(', ');
      console.log(
        `  ${when.padEnd(21)} asked ${stopAtAsk.length}; stop begun at each ask [${asked}]; ${outcome}; clock ${clock}`,
      );
      scenes += 1;
      underStop += stopAtAsk.filter(Boolean).length;
      shell.resetStop();
    }
  }
}
console.log(`\n${scenes} scenes; asks made with the stop already begun: ${underStop}`);
