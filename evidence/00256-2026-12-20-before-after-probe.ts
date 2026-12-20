// Probe: run one checkout's real board writer in a child process whose `gh` is a recording
// stand-in, optionally sending SIGTERM while the stand-in sleeps in the Status write.
// usage: bun probe.ts <checkout-root> <order|signal>
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
if [ -f "$dir/sleep" ]; then
  case "$line" in *"$(cat "$dir/sleep")"*) : > "$dir/marker"; sleep 0.4 ;; esac
fi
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
    data: {
      node: {
        fields: {
          nodes: [
            field('STATUS', 'Status', LANES.map((lane: { key: string }) => [`S-${lane.key}`, laneLabel(lane)])),
            field('PHASE', 'Phase', Object.keys(PHASES).map((phase) => [`P-${phase}`, phaseLabel(phase)])),
          ],
        },
      },
    },
  }),
);
if (mode === 'signal') writeFileSync(join(dir, 'sleep'), '--field-id STATUS');
const script = join(dir, 'case.ts');
writeFileSync(
  script,
  `
import { createBoardWriter, waitForBoard } from '${join(lib, 'board-writer.ts')}';
import { installStopHandler } from '${join(root, 'skills/fix-github-issue/lib/stop.ts')}';
if (Bun.which('gh') !== '${join(dir, 'gh')}') { console.error('the gh stand-in is not first on PATH'); process.exit(70); }
const writer = createBoardWriter({ id: 'BOARD', number: 1, title: 'Board', owner: 'stand-in-owner', url: 'url' }, 'o/r', (m) => console.log('LOG ' + m));
const card = (issue: number, lane: string) => Promise.resolve(writer.onLane({ issue, title: 'A title', lane }));
${
  mode === 'signal'
    ? `installStopHandler(console.log, () => waitForBoard(writer));
card(7, 'D4').then((landed) => console.log('FIRST ' + landed));
card(8, 'D2').then((landed) => console.log('SECOND ' + landed));
setInterval(() => {}, 1000);`
    : `const a = card(7, 'D4'); const b = card(7, 'D2');
console.log('FIRST ' + (await a)); console.log('SECOND ' + (await b));
await writer.settled();`
}
`,
);
const proc = Bun.spawn([process.execPath, script], {
  stdout: 'pipe',
  stderr: 'pipe',
  env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
});
const watchdog = setTimeout(() => proc.kill('SIGKILL'), 8000);
if (mode === 'signal') {
  while (!existsSync(join(dir, 'marker')) && proc.exitCode === null) await Bun.sleep(5);
  proc.kill('SIGTERM');
}
const [out, err, code] = await Promise.all([
  new Response(proc.stdout).text(),
  new Response(proc.stderr).text(),
  proc.exited,
]);
clearTimeout(watchdog);
const calls = existsSync(join(dir, 'calls'))
  ? readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).map((line) => {
      const words = line.split(' ');
      const after = (flag: string) => words[words.indexOf(flag) + 1];
      if (line.includes('fields(first:50)')) return 'fields';
      if (line.startsWith('project item-add')) return `item-add ${after('--url').split('/').pop()}`;
      if (line.startsWith('project item-edit')) return `item-edit ${after('--id')} ${after('--field-id')} ${after('--single-select-option-id')}`;
      return words.slice(0, 2).join(' ');
    })
  : [];
console.log(`exit code: ${code}`);
console.log('stdout:');
console.log(out.trimEnd().split('\n').map((l) => `  ${l}`).join('\n'));
if (err.trim()) console.log(`stderr:\n  ${err.trim()}`);
console.log('gh calls recorded, in order:');
for (const call of calls) console.log(`  ${call}`);
