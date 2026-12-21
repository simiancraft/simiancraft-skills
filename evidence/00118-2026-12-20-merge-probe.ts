// The merge hold (`waitForGo`), as it stands in the checkout this is started from, asked once per
// switch-file content. On a checkout with lib/line.ts it comes from createLine; otherwise
// readSwitch and waitForGo are cut from the text of loop.ts. One row per process, because the
// status line is module state. Reads only; one temporary directory, removed at the end.
//
//   bun merge-probe.ts            (current directory: the checkout root; prints every row)
//   bun merge-probe.ts <row>      (one row)
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROWS: [content: string | null, passFloorPause: boolean][] = [
  [null, false],
  ['go', false],
  ['Go \n', false],
  ['pause', false],
  ['pause\nlunch', false],
  ['pause\nfloor: liveness is down', false],
  ['pause\nfloor: liveness is down', true],
  ['pause\nlunch', true],
  ['stop', false],
  ['', false],
  ['finish', false],
  ['FINISH', false],
  [' finish \nplanned restart', false],
  ['finish', true],
];
const arg = process.argv[2];
if (arg === undefined) {
  for (let row = 0; row < ROWS.length; row++) {
    const child = Bun.spawnSync(['bun', import.meta.path, String(row)], { cwd: process.cwd(), env: { ...process.env, NO_COLOR: '1' } });
    process.stdout.write(child.stdout.toString() + child.stderr.toString());
  }
  process.exit(0);
}
const [content, passFloorPause] = ROWS[Number(arg)]!;
const burn = join(process.cwd(), 'skills/burn-down-github-issues');
const shell = await import(join(process.cwd(), 'skills/fix-github-issue/lib/shell.ts'));
const status = await import(join(burn, 'status.ts'));
status.configureStatus({ silent: true });
const dir = mkdtempSync(join(tmpdir(), 'merge-probe-'));
const switchFile = join(dir, 'line-switch');
if (content !== null) writeFileSync(switchFile, content);
const logged: string[] = [];
const log = (message: string) => {
  logged.push(message.replaceAll(dir, '<tmp>'));
};
let polls = 0;
let whileHolding = '(never held)';
const sleep = async () => {
  polls++;
  if (polls > 3) throw new Error('probe: more than three polls');
  whileHolding = status.lineState().state;
  writeFileSync(switchFile, 'go');
};
let waitForGo: (where: string, passFloorPause?: boolean) => Promise<void>;
if (existsSync(join(burn, 'lib/line.ts'))) {
  const { createLine } = await import(join(burn, 'lib/line.ts'));
  waitForGo = createLine({ switchFile, log, sleep, silent: () => true }).waitForGo;
} else {
  const source = readFileSync(join(burn, 'loop.ts'), 'utf8');
  const cut = (start: RegExp) => {
    const at = start.exec(source)!.index;
    return source.slice(at, source.indexOf('\n}\n', at) + 2);
  };
  const { FLOOR_PAUSE } = await import(join(burn, 'lib/floor/floor.ts'));
  const deps: Record<string, unknown> = {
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
  };
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(
    `${cut(/^function readSwitch\(/m)}\n${cut(/^async function waitForGo\(/m)}`,
  );
  waitForGo = new Function(...Object.keys(deps), `${js}\nreturn waitForGo;`)(...Object.values(deps));
}
await waitForGo('the merge queue', passFloorPause);
console.log(
  `file ${content === null ? '(absent)' : JSON.stringify(content)}  incident merge: ${passFloorPause}  ->  ${polls === 0 ? 'passed at once' : `held for ${polls} poll(s), until the probe wrote "go"`}; status while holding: ${whileHolding}; status at return: ${status.lineState().state}`,
);
for (const message of logged) console.log(`      log   ${message}`);
rmSync(dir, { recursive: true, force: true });
