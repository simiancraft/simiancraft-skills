// In one process, no signal: `beginStop()` sets the same flag the signal handler sets.
// Run from the root of a checkout: `bun <this file>`. It imports the checkout's own modules, so
// the same file runs unchanged at the base and at the head. Each case gets a directory of its own;
// an executable slot writes a file named `started` there. One line per call says whether it
// returned or threw; the closing line counts them.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const lib = (path: string) => join(root, 'skills', path);
const shell = await import(lib('fix-github-issue/lib/shell.ts'));
const { runCallback } = await import(lib('fix-github-issue/lib/callbacks.ts'));
const { runSizeCallback } = await import(lib('appraise-github-issues/lib/callbacks.ts'));
const { runCarveCallback } = await import(lib('carve-github-issue/lib/callbacks.ts'));
const { Floor } = await import(lib('burn-down-github-issues/lib/floor/floor.ts'));

const scratch = mkdtempSync(join(tmpdir(), 'callers-90-'));
const clean = (text: string) => text.replaceAll(scratch, '<scratch>').replaceAll(root, '<checkout>');
let returned = 0;
let threwStop = 0;
let threwOther = 0;

type Forms = { executable?: boolean; plainFile?: boolean; prompt?: 'text' | 'directory' };
function slotDir(id: string, name: string, forms: Forms): string {
  const dir = join(scratch, id);
  mkdirSync(dir, { recursive: true });
  if (forms.executable) {
    writeFileSync(join(dir, name), '#!/bin/sh\nprintf started > started\n');
    chmodSync(join(dir, name), 0o755);
  }
  if (forms.plainFile) writeFileSync(join(dir, name), '#!/bin/sh\nprintf started > started\n', { mode: 0o644 });
  if (forms.prompt === 'text') writeFileSync(join(dir, `${name}.md`), 'PROMPT TEXT\n');
  // A prompt form that exists and cannot be read as a file.
  if (forms.prompt === 'directory') mkdirSync(join(dir, `${name}.md`));
  return dir;
}

async function probe(id: string, what: string, dir: string, call: (log: (m: string) => void) => Promise<unknown>) {
  const logs: string[] = [];
  let line: string;
  try {
    const value = await call((m) => logs.push(m));
    returned++;
    line = `returned ${JSON.stringify(value)}`;
  } catch (error) {
    const stop = error instanceof shell.RunStopping;
    if (stop) threwStop++;
    else threwOther++;
    line = `THREW ${stop ? 'RunStopping' : (error as Error).constructor.name}: ${(error as Error).message.split('\n')[0]}`;
  }
  console.log(`${id}  ${what}`);
  console.log(`      ${clean(line)}`);
  console.log(`      callback file exists: ${existsSync(join(dir, 'started'))}; logged: ${JSON.stringify(logs.map(clean))}`);
}

console.log(`isStopping=${shell.isStopping()}  (no stop yet)`);
{
  const dir = slotDir('n1', 'on-test', { executable: true });
  await probe('n1', 'runCallback, executable form', dir, (log) => runCallback(dir, 'on-test', {}, log));
}
{
  const dir = slotDir('n2', 'on-test', { prompt: 'directory' });
  await probe('n2', 'runCallback, prompt form that cannot be read', dir, (log) => runCallback(dir, 'on-test', {}, log));
}
{
  const dir = slotDir('n3', 'on-size', { prompt: 'directory' });
  await probe('n3', 'runSizeCallback, prompt form that cannot be read', dir, (log) =>
    runSizeCallback({ dryRun: false } as never, dir, { engine: 'fixture' } as never, { number: 1 } as never, { points: 3 } as never, log),
  );
}

shell.beginStop();
console.log(`isStopping=${shell.isStopping()}  (beginStop called)`);
{
  const dir = slotDir('s1', 'on-test', { executable: true });
  await probe('s1', 'runCallback, executable form', dir, (log) => runCallback(dir, 'on-test', {}, log));
}
{
  const dir = slotDir('s2', 'on-test', { executable: true, prompt: 'text' });
  await probe('s2', 'runCallback, executable and prompt forms', dir, (log) => runCallback(dir, 'on-test', {}, log));
}
{
  const dir = slotDir('s3', 'on-test', { prompt: 'text' });
  await probe('s3', 'runCallback, prompt form only', dir, (log) => runCallback(dir, 'on-test', {}, log));
}
{
  const dir = slotDir('s4', 'on-test', {});
  await probe('s4', 'runCallback, no slot', dir, (log) => runCallback(dir, 'on-test', {}, log));
}
{
  const dir = slotDir('s5', 'on-test', { plainFile: true });
  await probe('s5', 'runCallback, a file of that name that is not executable', dir, (log) => runCallback(dir, 'on-test', {}, log));
}
{
  const dir = slotDir('s6', 'on-size', { executable: true });
  await probe('s6', 'runSizeCallback, executable on-size', dir, (log) =>
    runSizeCallback({ dryRun: false } as never, dir, { engine: 'fixture' } as never, { number: 1 } as never, { points: 3 } as never, log),
  );
}
{
  const dir = slotDir('s7', 'on-carve-pass', { executable: true });
  await probe('s7', 'runCarveCallback, executable on-carve-pass', dir, (log) => runCarveCallback(dir, 'on-carve-pass', {} as never, log));
}
{
  // Floor.slot is private and a Floor needs a whole environment to construct, so the method runs
  // on an object that has the Floor prototype (its real `checkpoint` and `halted`) and only the
  // fields `slot` reads.
  const dir = slotDir('s8', 'on-walk', { executable: true });
  await probe('s8', 'Floor.slot (real method, receiver built by hand), executable on-walk', dir, (log) => {
    const floor = Object.assign(Object.create(Floor.prototype), {
      o: { ctx: { dryRun: false }, callbacksDir: dir, log, seats: { callback: { engine: 'fixture' } } },
      rehearsal: false,
      stopped: false,
    });
    return floor.slot('on-walk', {}, {});
  });
}
console.log(`calls: ${returned + threwStop + threwOther}; returned: ${returned}; threw RunStopping: ${threwStop}; threw something else: ${threwOther}`);
rmSync(scratch, { recursive: true, force: true });
