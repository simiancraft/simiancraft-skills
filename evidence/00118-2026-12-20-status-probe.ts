// Prints what the operator sees: the real status.ts board line and pulse, and the real line hold
// of lib/line.ts reporting through them, over a real switch file. Then tests every line the hold
// logged against the event pattern of watch.ts, cut from its source text. Reads only; one
// temporary directory, removed at the end.
//
//   bun status-probe.ts      (current directory: the checkout root)
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const burn = join(process.cwd(), 'skills/burn-down-github-issues');
const status = await import(join(burn, 'status.ts'));
const { createLine } = await import(join(burn, 'lib/line.ts'));
const dir = mkdtempSync(join(tmpdir(), 'status-probe-'));
const switchFile = join(dir, 'line-switch');
const logged: string[] = [];
let polls = 0;
const line = createLine({
  switchFile,
  log: (message: string) => {
    logged.push(message.replaceAll(dir, '<tmp>'));
  },
  sleep: async () => {
    polls++;
    writeFileSync(switchFile, 'go');
  },
  silent: () => true,
});
const printed: string[] = [];
const realLog = console.log;
console.log = (...parts: unknown[]) => {
  printed.push(parts.map(String).join(' '));
  realLog(...parts);
};
const step = (text: string) => console.log(`\n--- ${text}`);
status.configureStatus({ silent: false });

step('no switch file: a card is marked, then the pulse');
console.log(`holdForDispatch('#11') -> ${await line.holdForDispatch('#11')}`);
status.mark(11, 'first card', 'B1');
status.pulse();

step('the file is written "finish" with a reason on the second line; a worker seam asks');
writeFileSync(switchFile, 'finish\nplanned restart at noon');
console.log(`holdForDispatch('#12') -> ${await line.holdForDispatch('#12')}`);
console.log(`lineFinishing() -> ${line.lineFinishing()}`);
status.mark(11, 'first card', 'B1');
status.pulse();

step('the merge seam asks while the file reads "finish": it holds, and the probe writes "go" on the first poll');
await line.waitForGo('the merge queue');
console.log(`waitForGo('the merge queue') returned after ${polls} poll(s)`);

step('the file now reads "go": a worker seam asks again, a card is marked, then the pulse');
console.log(`holdForDispatch('#13') -> ${await line.holdForDispatch('#13')}`);
console.log(`lineFinishing() -> ${line.lineFinishing()}`);
status.mark(11, 'first card', 'B1');
status.pulse();
console.log(`lineState().state -> ${status.lineState().state}; reason -> ${status.lineState().reason}`);

step('the file is written "pause": the merge seam holds, a worker seam still refuses');
writeFileSync(switchFile, 'pause\nlunch');
const before = polls;
await line.waitForGo('the merge queue');
console.log(`waitForGo held for ${polls - before} poll(s); lineState().state -> ${status.lineState().state}`);

step('every line the hold logged, and whether the watch.ts event pattern matches it');
const watch = readFileSync(join(burn, 'watch.ts'), 'utf8');
const start = watch.indexOf('const EVENT = new RegExp(');
const text = watch.slice(start, watch.indexOf('\n);\n', start) + 3);
const EVENT: RegExp = new Function(`${text}\nreturn EVENT;`)();
const without = new RegExp(EVENT.source.replace("|finishing", ''));
for (const message of logged)
  console.log(`${EVENT.test(message) ? 'shown ' : 'HIDDEN'}  ${message}`);
step('a second hold that is not silenced, over a file reading "finish": the console line it prints on its second poll');
writeFileSync(switchFile, 'finish\nplanned restart at noon');
let loud = 0;
const second = createLine({
  switchFile,
  log: () => {},
  sleep: async () => {
    loud++;
    if (loud === 2) writeFileSync(switchFile, 'go');
  },
  silent: () => false,
});
await second.waitForGo('the merge queue');
console.log(`waitForGo('the merge queue') returned after ${loud} poll(s)`);

step('every console line above that carries the finishing flag, against the same pattern with and without its new "finishing" entry');
for (const message of [...new Set(printed.filter((l) => l.includes('🏁')).map((l) => l.trim()))])
  realLog(`with: ${EVENT.test(message) ? 'shown ' : 'HIDDEN'}  without: ${without.test(message) ? 'shown ' : 'HIDDEN'}  ${message}`);
rmSync(dir, { recursive: true, force: true });
