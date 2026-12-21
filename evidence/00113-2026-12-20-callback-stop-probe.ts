// Real process, real SIGINT. Run from the root of a checkout: `bun <this file>`.
// It imports the checkout's own modules, so the same file runs unchanged at any commit that has
// `runCallback`. A child driver holds a claim on a fake tracker, sits in a synchronous one-second
// read, and then calls `runCallback` on a slot whose executable writes a file named `started`.
// The parent sends SIGINT (or nothing) as soon as the child prints READY, then prints everything
// the child wrote, its exit code, and whether the file exists.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const fix = (file: string) => join(root, 'skills', 'fix-github-issue', 'lib', file);
const carve = (file: string) => join(root, 'skills', 'carve-github-issue', 'lib', file);
const scratch = mkdtempSync(join(tmpdir(), 'probe-90-'));

async function drive(label: string, signals: number) {
  const dir = mkdtempSync(join(scratch, 'callback-'));
  writeFileSync(join(dir, 'on-test'), '#!/bin/sh\nprintf started > started\n', { mode: 0o755 });
  const script = join(scratch, `driver-${label}.ts`);
  writeFileSync(
    script,
    `import { FakeTracker, fakeIssue } from '${carve('fake-tracker.ts')}';
import { claim } from '${carve('claims.ts')}';
import { RunStopping, isStopping } from '${fix('shell.ts')}';
import { runCallback } from '${fix('callbacks.ts')}';
import { installStopHandler } from '${fix('stop.ts')}';
const io = new FakeTracker('loop-bot', [fakeIssue(1)]);
const ctx = { botLogin: 'loop-bot', runId: 'host-1-1', dryRun: false, dryRunLog: [], project: { repo: 'o/r' }, log: () => {}, io } as never;
installStopHandler((m) => console.log('STOP-LOG ' + m), () => console.log('BEFORE-EXIT'));
const handle = await claim(ctx, io, 1, 'working');
if (handle === 'busy') throw new Error('busy');
console.log('READY');
try {
  Bun.spawnSync(['sleep', '1']);
  console.log('READ DONE, isStopping=' + isStopping());
  try {
    const result = await runCallback(${JSON.stringify(dir)}, 'on-test', {}, (m) => console.log('CALLBACK-LOG ' + m));
    console.log('CALLBACK RETURNED ' + JSON.stringify(result));
  } catch (error) {
    console.log('CALLBACK THREW RunStopping=' + (error instanceof RunStopping) + ': ' + (error as Error).message);
    throw error;
  }
} finally {
  handle.release();
  console.log('RELEASED ' + io.view(1).comments.some((c) => c.body.startsWith('<!-- carve-unclaim')));
}
`,
  );
  const proc = Bun.spawn(['bun', script], { stdout: 'pipe', stderr: 'pipe' });
  const reader = proc.stdout.getReader();
  let out = '';
  while (!out.includes('READY')) {
    const chunk = await reader.read();
    if (chunk.done) break;
    out += new TextDecoder().decode(chunk.value);
  }
  for (let i = 0; i < signals; i++) {
    proc.kill('SIGINT');
    await Bun.sleep(150);
  }
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    out += new TextDecoder().decode(chunk.value);
  }
  const code = await proc.exited;
  const clean = (text: string) => text.replaceAll(scratch, '<scratch>').replaceAll(root, '<checkout>');
  console.log(`== ${label}: ${signals} SIGINT sent after READY`);
  for (const line of out.trim().split('\n')) console.log(`   child> ${clean(line)}`);
  console.log(`   exit code: ${code}`);
  console.log(`   file written by the callback exists: ${existsSync(join(dir, 'started'))}`);
  // Read after the child is gone, so a callback still running would have had time to write.
  await Bun.sleep(300);
  console.log(`   file exists 300 ms after the exit: ${existsSync(join(dir, 'started'))}`);
}

await drive('signal', 1);
await drive('control', 0);
rmSync(scratch, { recursive: true, force: true });
