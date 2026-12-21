// Runs the two worker dispatch bodies of loop.ts, as they stand in the checkout this is started
// from, against a real switch file and the real pools. Nothing is imported from loop.ts: the
// `resumePull` function and the Ready callback handed to `refillingPool` are cut from its source
// text and evaluated with stand-ins for everything past the line hold. Reads only; writes one
// temporary directory under the system temp folder and removes it.
//
//   bun seam-probe.ts <ready|resume> <finish|pause>      (current directory: the checkout root)
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [seam = 'ready', word = 'finish'] = process.argv.slice(2);
const root = process.cwd();
const burn = join(root, 'skills/burn-down-github-issues');
const loopSource = readFileSync(join(burn, 'loop.ts'), 'utf8');
const { pool, refillingPool } = await import(join(root, 'skills/fix-github-issue/lib/pool.ts'));
const shell = await import(join(root, 'skills/fix-github-issue/lib/shell.ts'));
const status = await import(join(burn, 'status.ts'));

const dir = mkdtempSync(join(tmpdir(), 'seam-probe-'));
const switchFile = join(dir, 'line-switch');
const say = (text: string) => console.log(text.replaceAll(dir, '<tmp>'));
const lineLog: string[] = [];
const log = (message: string) => {
  lineLog.push(message);
  say(`    log   ${message}`);
};
let polls = 0;
const sleep = async () => {
  polls++;
  if (polls > 5) throw new Error('probe: more than five polls');
  say(`    poll ${polls}: the hold slept; the probe now writes "go"`);
  writeFileSync(switchFile, 'go');
};

function cut(start: RegExp, end: string): string {
  const match = start.exec(loopSource);
  if (!match) throw new Error(`loop.ts has no ${start}`);
  return loopSource.slice(match.index, loopSource.indexOf(end, match.index) + end.trimEnd().length);
}
function build(text: string, name: string, deps: Record<string, unknown>) {
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(text);
  return new Function(...Object.keys(deps), `${js}\nreturn ${name};`)(...Object.values(deps));
}

// The line hold itself: lib/line.ts where the checkout has one, otherwise the two functions
// loop.ts defines, cut from its text the same way.
let holds: Record<string, unknown>;
if (existsSync(join(burn, 'lib/line.ts'))) {
  const { createLine } = await import(join(burn, 'lib/line.ts'));
  const line = createLine({ switchFile, log, sleep, silent: () => true });
  holds = { holdForDispatch: line.holdForDispatch, waitForGo: line.waitForGo };
  say('line hold: createLine from lib/line.ts');
} else {
  const { FLOOR_PAUSE } = await import(join(burn, 'lib/floor/floor.ts'));
  const text = `${cut(/^function readSwitch\(/m, '\n}\n')}\n${cut(/^async function waitForGo\(/m, '\n}\n')}`;
  const waitForGo = build(text, 'waitForGo', {
    existsSync,
    readFileSync,
    SWITCH_FILE: switchFile,
    SWITCH_POLL_MS: 30 * 1000,
    FLOOR_PAUSE,
    SILENT: true,
    isStopping: shell.isStopping,
    RunStopping: shell.RunStopping,
    setLine: status.setLine,
    lineState: status.lineState,
    elapsed: status.elapsed,
    stamp: status.stamp,
    stoppableSleep: sleep,
    log,
  });
  holds = { waitForGo };
  say('line hold: readSwitch and waitForGo cut from loop.ts (no lib/line.ts in this checkout)');
}

const started: number[] = [];
const reached: string[] = [];
/** The stand-in for the worker: the first one writes the word while it is in flight. */
async function work(number: number) {
  started.push(number);
  say(`  #${number} DISPATCHED (worker stand-in started)`);
  if (number === 1) {
    writeFileSync(switchFile, word);
    say(`    the probe writes "${word}" while #1 is in flight`);
    await new Promise((done) => setTimeout(done, 20));
    say('    #1 finishes');
  }
}
/** Before the late arrival: make sure the file reads "go", so only a latch can still refuse. */
function goBeforeLateArrival() {
  const now = readFileSync(switchFile, 'utf8');
  if (now !== 'go') {
    writeFileSync(switchFile, 'go');
    say(`  the probe writes "go" over "${now}" before the late arrival`);
  } else say('  the switch file already reads "go" before the late arrival');
}
const issue = (number: number) => ({ number, title: `issue ${number}`, labels: [] });
const shared = {
  ...holds,
  ctx: { repoRoot: '/repo', project: { worktreeRoot: '../lanes' } },
  MAX_POINTS: 2,
  SEATS: { confirmer: 'confirmer' },
  log,
  place: (number: number, _title: string, lane: string) => reached.push(`place #${number} ${lane}`),
};

status.configureStatus({ silent: false });
say(`seam: ${seam}; word written mid-run: ${word}; three items, one at a time; switch file absent at the start`);
if (seam === 'ready') {
  const text = cut(/async \(issue\) => \{\n {6}(?:await waitForGo|if \(!\(await holdForDispatch)/, '\n    },\n');
  const body = text.slice(0, text.lastIndexOf(','));
  say(`body under test, first line: ${body.split('\n')[1]?.trim()}`);
  const callback = build(`const readyCallback = ${body};`, 'readyCallback', {
    ...shared,
    fixIssue: async (_ctx: unknown, item: { number: number }) => {
      await work(item.number);
      return { outcome: 'merged' };
    },
  });
  let asked = 0;
  await refillingPool(
    [1, 2, 3].map(issue),
    1,
    callback,
    async () => {
      asked++;
      // One late arrival, offered once, with "go" in the file.
      if (asked === 4) {
        goBeforeLateArrival();
        say('  the refill offers #4');
        return [issue(4)];
      }
      return [];
    },
    (item: { number: number }) => `#${item.number}`,
  );
} else {
  const text = cut(/^async function resumePull\(/m, '\n}\n');
  say(`body under test, first line: ${text.split('\n').find((l) => /waitForGo|holdForDispatch/.test(l))?.trim()}`);
  const resumePull = build(text, 'resumePull', {
    ...shared,
    resolve,
    isStopping: shell.isStopping,
    RunStopping: shell.RunStopping,
    claimHolder: (_ctx: unknown, number: number) => {
      reached.push(`claimHolder #${number}`);
      return null;
    },
    keepsOut: () => false,
    judgeLane: (_ctx: unknown, number: number) => {
      reached.push(`judgeLane #${number}`);
      return { kind: 'clean-at-head', reason: '' };
    },
    sh: () => JSON.stringify({ headRefOid: 'head' }),
    parkForInspection: () => reached.push('parkForInspection'),
    lastObjection: (number: number) => {
      reached.push(`lastObjection #${number}`);
      return null;
    },
    redriveIssue: async (_ctx: unknown, item: { number: number }) => {
      reached.push(`redriveIssue #${item.number}`);
      await work(item.number);
      return { outcome: 'merged' };
    },
  });
  const entry = (number: number) => ({ issue: issue(number), pull: { number: 100 + number, branch: `fix/x-${number}` } });
  await pool([1, 2, 3].map(entry), 1, resumePull, (item: { issue: { number: number } }) => `#${item.issue.number}`);
  goBeforeLateArrival();
  say('  one more pull request, #4, offered after the pool settled');
  await pool([entry(4)], 1, resumePull, (item: { issue: { number: number } }) => `#${item.issue.number}`);
}

say('');
say(`RESULT dispatched: [${started.join(', ')}]`);
say(`RESULT polls of the hold: ${polls}`);
say(`RESULT log lines saying "refusing": ${lineLog.filter((l) => l.includes('refusing')).length}`);
say(`RESULT log lines saying "holding": ${lineLog.filter((l) => l.includes('holding')).length}`);
say(`RESULT reached past the hold: ${reached.length === 0 ? '(nothing but the dispatches above)' : reached.join('; ')}`);
say(`RESULT status line state at the end: ${status.lineState().state}`);
say(`RESULT run stopping: ${shell.isStopping()}`);
rmSync(dir, { recursive: true, force: true });
