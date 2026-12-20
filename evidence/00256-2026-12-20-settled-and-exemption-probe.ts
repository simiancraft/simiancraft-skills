// Probe 2: two behaviours no committed case pins down.
//  settle: a card placed while settled() is already waiting is waited for too.
//  scope:  the stop exemption follows a continuation registered inside finishDespiteStop.
// usage: bun probe2.ts <checkout-root> <settle|scope>
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [root, mode] = process.argv.slice(2);
const lib = join(root, 'skills/burn-down-github-issues/lib');
const { LANES, laneLabel, PHASES, phaseLabel } = await import(join(lib, 'lanes.ts'));
const dir = mkdtempSync(join(tmpdir(), 'probe-gh-'));
writeFileSync(
  join(dir, 'gh'),
  `#!/bin/sh
dir=$(dirname "$0")
line="$*"
printf '%s\\n' "$line" >> "$dir/calls"
case "$line" in *'--field-id STATUS'*) sleep 0.4 ;; esac
case "$line" in
  *'fields(first:50)'*) cat "$dir/fields.json" ;;
  'project item-add '*) rest=\${line##*/issues/}; echo "item-\${rest%% *}" ;;
esac
`,
  { mode: 0o755 },
);
const field = (id: string, name: string, names: Array<[string, string]>) => ({
  id,
  name,
  options: names.map(([optionId, optionName]) => ({ id: optionId, name: optionName })),
});
writeFileSync(
  join(dir, 'fields.json'),
  JSON.stringify({
    data: { node: { fields: { nodes: [
      field('STATUS', 'Status', LANES.map((lane: { key: string }) => [`S-${lane.key}`, laneLabel(lane)])),
      field('PHASE', 'Phase', Object.keys(PHASES).map((phase) => [`P-${phase}`, phaseLabel(phase)])),
    ] } } },
  }),
);
const script = join(dir, 'case.ts');
writeFileSync(
  script,
  `
import { existsSync, readFileSync } from 'node:fs';
import { createBoardWriter } from '${join(lib, 'board-writer.ts')}';
import { beginStop, finishDespiteStop, isFinishing } from '${join(root, 'skills/fix-github-issue/lib/shell.ts')}';
if (Bun.which('gh') !== '${join(dir, 'gh')}') { console.error('the gh stand-in is not first on PATH'); process.exit(70); }
const writer = createBoardWriter({ id: 'BOARD', number: 1, title: 'Board', owner: 'stand-in-owner', url: 'url' }, 'o/r', (m) => console.log('LOG ' + m));
const recorded = () => existsSync('${join(dir, 'calls')}') ? readFileSync('${join(dir, 'calls')}', 'utf8').split('\\n').filter(Boolean).length : 0;
const card = (issue: number, lane: string) => writer.onLane({ issue, title: 'A title', lane });
${
  mode === 'settle'
    ? `card(7, 'D4');
// Card 8 is placed 150 ms in, while card 7's Status write is still sleeping and settled() is already waiting.
setTimeout(() => { console.log('card 8 placed with ' + recorded() + ' call(s) recorded'); card(8, 'D2'); }, 150);
await writer.settled();
console.log('settled() resolved with ' + recorded() + ' call(s) recorded (7 = both cards landed; 4 = only card 7)');`
    : `let inside: Promise<boolean> | undefined;
await finishDespiteStop(async () => { inside = Promise.resolve().then(() => isFinishing()); });
console.log('isFinishing() in a continuation registered inside finishDespiteStop, run after it returned: ' + (await inside));
console.log('isFinishing() outside: ' + isFinishing());`
}
`,
);
const proc = Bun.spawn([process.execPath, script], {
  stdout: 'pipe',
  stderr: 'pipe',
  env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
});
const watchdog = setTimeout(() => proc.kill('SIGKILL'), 8000);
const [out, err, code] = await Promise.all([
  new Response(proc.stdout).text(),
  new Response(proc.stderr).text(),
  proc.exited,
]);
clearTimeout(watchdog);
console.log(`exit code: ${code}`);
console.log(out.trimEnd().split('\n').map((l) => `  ${l}`).join('\n'));
if (err.trim()) console.log(`stderr:\n  ${err.trim()}`);
