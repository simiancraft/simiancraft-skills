// real-clock-probe.ts: the waits on the real clock, with a context built by the checkout's own
// createContext. Started by real-gh-run.sh, so every `gh` is the real binary asking the stand-in
// server (gh-rate-server.ts). The whole run takes a little over three minutes of real time.
//
//   <dir>/real-gh-run.sh <checkout> <path to this file>
//
// Scene 1: createContext carries a `sleep` it is given onto the context, and the wait uses it.
// Scene 2: no `sleep` given, a refusal that never ends, and beginStop() 2.5 s into the first wait.
// Scene 3: no `sleep` given, two refusals then an answer: the real 60 s and 120 s waits.
// A timer ticks throughout scenes 2 and 3; its count shows whether the event loop kept turning.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.PROOF_DIR as string;
const lib = join(process.cwd(), 'skills/fix-github-issue/lib');
const shell = await import(join(lib, 'shell.ts'));
const { createContext } = await import(join(lib, 'context.ts'));

const mode = (words: string) => {
  writeFileSync(join(dir, 'mode'), `${words}\n`);
  appendFileSync(join(dir, 'req.log'), `# mode: ${words}\n`);
};
const served = (): string => {
  const log = readFileSync(join(dir, 'req.log'), 'utf8').trimEnd().split('\n');
  const since = log.slice(log.findLastIndex((line) => line.startsWith('# mode')) + 1);
  return `server answered ${since.length} [${since.map((l) => l.split(' ')[0]).join(', ')}]`;
};

const lines: string[] = [];
const context = (sleep?: (ms: number) => Promise<void>) =>
  createContext({
    project: { repo: 'o/r', worktreeRoot: '.loop' },
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: {},
    repoRoot: process.cwd(),
    invokeRoot: process.cwd(),
    promptsDirs: [],
    dryRun: false,
    botLogin: 'loop-bot',
    log: (line: string) => lines.push(line),
    step: () => {},
    sleep,
  });
const LABELS = 'repos/{repo}/issues/7/labels';
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

// When each gh was started, without changing what is run: the real spawnSync is still called.
const realSpawn = Bun.spawnSync.bind(Bun) as (...args: unknown[]) => unknown;
let began = 0;
let asks: number[] = [];
(Bun as unknown as { spawnSync: unknown }).spawnSync = (...args: unknown[]) => {
  const argv = args[0] as string[];
  if (Array.isArray(argv) && argv[0] === 'gh') asks.push(Date.now() - began);
  return realSpawn(...args);
};

console.log('== 1. a sleep given to createContext is the one the wait uses ==');
{
  let counted = 0;
  const sleep = async (ms: number) => {
    counted += ms;
  };
  const ctx = context(sleep);
  console.log(`ctx.sleep is the function given: ${ctx.sleep === sleep}`);
  mode('secondary ok');
  began = Date.now();
  const answer = await shell.apiWaiting(ctx, LABELS);
  console.log(
    `apiWaiting returned ${JSON.stringify(answer)}; ${served()}; counted ${counted} ms on the given sleep; real time ${Date.now() - began < 5000 ? 'under 5 s' : seconds(Date.now() - began)}`,
  );
}

console.log('\n== 2. no sleep given: a stop 2.5 s into the first real wait ==');
{
  const ctx = context();
  console.log(`ctx.sleep: ${ctx.sleep}`);
  mode('secondary');
  lines.length = 0;
  asks = [];
  let ticks = 0;
  const ticker = setInterval(() => {
    ticks += 1;
  }, 100);
  began = Date.now();
  setTimeout(() => {
    console.log(`beginStop() at ${seconds(Date.now() - began)}`);
    shell.beginStop();
  }, 2500);
  const outcome = await shell.apiWaiting(ctx, LABELS).then(
    (answer: string) => `returned ${JSON.stringify(answer)}`,
    (error: Error) => `threw ${error.constructor.name}: ${error.message}`,
  );
  const took = Date.now() - began;
  clearInterval(ticker);
  console.log(`apiWaiting ${outcome}`);
  console.log(`ended at ${seconds(took)}; gh started at ${asks.map(seconds).join(', ')}; ${served()}`);
  console.log(`a 100 ms timer ticked ${ticks} times meanwhile`);
  for (const line of lines) console.log(`log: ${line}`);
  // Nothing is asked afterwards either: wait past where a second ask would have been due had the
  // stop only been noticed late, then read the server's log again.
  await Bun.sleep(1500);
  console.log(`1.5 s later: ${served()}`);
  shell.resetStop();
}

console.log('\n== 3. no sleep given: refused twice, then answered, on the real clock ==');
{
  const ctx = context();
  mode('secondary secondary ok');
  lines.length = 0;
  asks = [];
  let ticks = 0;
  const ticker = setInterval(() => {
    ticks += 1;
  }, 1000);
  began = Date.now();
  const outcome = await shell.apiWaiting(ctx, LABELS).then(
    (answer: string) => `returned ${JSON.stringify(answer)}`,
    (error: Error) => `threw ${error.constructor.name}: ${error.message}`,
  );
  const took = Date.now() - began;
  clearInterval(ticker);
  console.log(`apiWaiting ${outcome}`);
  console.log(`ended at ${seconds(took)}; gh started at ${asks.map(seconds).join(', ')}; ${served()}`);
  console.log(`a 1 s timer ticked ${ticks} times meanwhile`);
  for (const line of lines) console.log(`log: ${line}`);
}
