// Runs the real refillingPool in a process of its own, once with a synchronous child that sends
// SIGINT to the driver and reads on for 0.2 s, and once with a child that only reads. Prints the
// marks each run left. Usage: bun probe.ts <repo-root> <scratch-dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] as string;
const scratch = process.argv[3] as string;
mkdirSync(scratch, { recursive: true });
const LIB = join(root, 'skills', 'fix-github-issue', 'lib');
const CARVE = join(root, 'skills', 'carve-github-issue', 'lib');

type Case = { name: string; at: string; items: number[]; size: number; slow?: number };
const cases: Case[] = [
  { name: 'A. signal before the first dequeue; queue [1,2], size 2', at: 'before the pool', items: [1, 2], size: 2 },
  { name: "B. signal inside worker 1's synchronous read; queue [1,2], size 2", at: 'in the first worker', items: [1, 2], size: 2 },
  { name: 'C. signal just before the only worker settles; queue [1], size 1', at: 'as the worker settles', items: [1], size: 1 },
  { name: 'D. signal before an empty pool (the idle ask); queue [], size 1', at: 'before the pool', items: [], size: 1 },
  { name: 'E. signal inside the first refill, which returns item 9; queue [1], size 1', at: 'in a refill', items: [1], size: 1 },
  { name: "F. (extra) signal inside worker 1's read with spare capacity for two more; queue [1,2,3,4], size 3", at: 'in the first worker', items: [1, 2, 3, 4], size: 3 },
  { name: 'G. (extra) signal inside the first refill while worker 2 is still in flight; queue [1,2], size 2, worker 2 runs 400 ms', at: 'in a refill', items: [1, 2], size: 2, slow: 2 },
];

const script = (c: Case, signal: boolean) => `
import { FakeTracker, fakeIssue } from '${join(CARVE, 'fake-tracker.ts')}';
import { claim } from '${join(CARVE, 'claims.ts')}';
import { isStopping } from '${join(LIB, 'shell.ts')}';
import { installStopHandler } from '${join(LIB, 'stop.ts')}';
import { refillingPool } from '${join(LIB, 'pool.ts')}';
const io = new FakeTracker('loop-bot', [fakeIssue(1)]);
const ctx = { botLogin: 'loop-bot', runId: 'host-1-1', dryRun: false, dryRunLog: [], project: { repo: 'o/r' }, log: () => {}, io } as never;
installStopHandler((m) => console.log('LOG ' + m), () => console.log('BEFORE-EXIT'));
const handle = await claim(ctx, io, 1, 'working');
if (handle === 'busy') throw new Error('busy');
console.error = (...said) => console.log('ERROR ' + said.join(' '));
const at = ${JSON.stringify(c.at)};
const read = () => {
  Bun.spawnSync(['sh', '-c', (${signal} ? 'kill -INT ' + process.pid + '; ' : '') + 'sleep 0.2']);
  console.log('READ returned; isStopping() = ' + isStopping());
};
let asks = 0;
try {
  if (at === 'before the pool') read();
  await refillingPool(
    ${JSON.stringify(c.items)},
    ${c.size},
    async (n) => {
      console.log('WORK ' + n);
      if (at === 'in the first worker' && n === 1) read();
      await Bun.sleep(n === ${c.slow ?? -1} ? 400 : 50);
      if (at === 'as the worker settles' && n === 1) read();
      console.log('DONE ' + n);
    },
    async () => {
      asks++;
      console.log('REFILL ' + asks);
      if (at === 'in a refill' && asks === 1) read();
      return asks === 1 ? [9] : [];
    },
  );
  console.log('POOL RETURNED');
} finally {
  handle.release();
  console.log('RELEASED ' + io.view(1).comments.some((c) => c.body.startsWith('<!-- carve-unclaim')));
}
`;

let n = 0;
for (const c of cases) {
  console.log(`## ${c.name}`);
  for (const signal of [true, false]) {
    const file = join(scratch, `driver-${n++}.ts`);
    writeFileSync(file, script(c, signal));
    const proc = Bun.spawn(['bun', file], { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    console.log(signal ? '-- with SIGINT during the read' : '-- control, no signal');
    for (const line of out.trim().split('\n')) console.log(`   ${line}`);
    console.log(`   [exit ${code}; stderr ${err === '' ? 'empty' : JSON.stringify(err)}]`);
  }
  console.log('');
}
