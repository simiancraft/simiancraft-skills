// The edits the two label test files let through, looked at again.
// Usage: bun survivors.ts <scratch checkout> probe|suite <id,id,...>
//   probe  runs transition-probe.ts waiting under each edit
//   suite  runs the whole `bun test` under each edit (`none` is the unedited file)
import { readFileSync, writeFileSync } from 'node:fs';

const [checkout, mode, ids] = process.argv.slice(2);
const here = import.meta.dir;
const file = `${checkout}/skills/fix-github-issue/lib/labels.ts`;
const original = readFileSync(file, 'utf8');
const NOT_FOUND = 'if (unanswered(error) || !/not found/i.test((error as Error).message)) throw error;';
type Edit = { what: string; find: string; replace: string; nth?: number };
const EDITS: Record<string, Edit> = {
  none: { what: 'the unedited file', find: '', replace: '' },
  B2: { what: '`unanswered` no longer counts a stop', find: 'error instanceof RateLimitWaitExhausted || error instanceof RunStopping;', replace: 'error instanceof RateLimitWaitExhausted;' },
  B3: { what: 'label ensure: the `already exists` catch loses its guard', find: 'if (unanswered(error) || !/already exists/i.test((error as Error).message)) throw error;', replace: 'if (!/already exists/i.test((error as Error).message)) throw error;' },
  B4: { what: 'count mark: the `not found` catch loses its guard', find: NOT_FOUND, nth: 1, replace: 'if (!/not found/i.test((error as Error).message)) throw error;' },
  B5: { what: 'coded-by mark: the `not found` catch loses its guard', find: NOT_FOUND, nth: 2, replace: 'if (!/not found/i.test((error as Error).message)) throw error;' },
  B8: { what: 'label ensure: a dry run remembers the label', find: '  if (!ctx.dryRun) ensuredLabels.add(key);', replace: '  ensuredLabels.add(key);' },
  D3: { what: 'recordCodedBy: a label gone at the mark is not forgotten before it is ensured again', find: '    forgetLabel(ctx, label);\n', nth: 2, replace: '' },
  D12: { what: 'closeIssue: an announcement on a closed thread counts as pending', find: "  if (thread.state !== 'OPEN') return false;\n", replace: '' },
  D13: { what: 'closeIssue (synchronous): the driver is never told', find: 'if (closedAt === null || !ctx.onClosed) return;', nth: 1, replace: 'if (closedAt !== undefined) return;' },
};
function apply(edit: Edit): string {
  if (!edit.find) return original;
  const parts = original.split(edit.find);
  const nth = edit.nth ?? 1;
  if (parts.length < nth + 1) throw new Error(`found ${parts.length - 1} occurrences`);
  return parts.slice(0, nth).join(edit.find) + edit.replace + parts.slice(nth).join(edit.find);
}
const sh = (cmd: string[], cwd: string) => {
  const proc = Bun.spawnSync(['timeout', '-s', 'KILL', '900', ...cmd], { cwd, stdout: 'pipe', stderr: 'pipe' });
  return { code: proc.exitCode, out: proc.stdout.toString() + proc.stderr.toString() };
};
try {
  for (const id of ids.split(',')) {
    const edit = EDITS[id];
    writeFileSync(file, apply(edit));
    console.log(`${id.padEnd(4)} ${edit.what}`);
    if (mode === 'probe') {
      const run = sh([`${here}/run-probe.sh`, checkout, 'waiting'], here);
      console.log(`     probe waiting: ${/(\d+ scenes checked.*)/.exec(run.out)?.[1] ?? `stops (exit ${run.code})`}`);
      for (const line of run.out.split('\n').filter((l) => l.startsWith('FAIL')).slice(0, 6)) console.log(`       ${line.slice(0, 170)}`);
    } else {
      const run = sh(['bun', 'test'], checkout);
      const fails = [...new Set(run.out.split('\n').filter((l) => l.startsWith('(fail)')).map((l) => l.replace(/ \[[\d.]+ms\]$/, '')))];
      console.log(`     whole suite: ${/\n\s*(\d+) pass/.exec(run.out)?.[1]} pass, ${/\n\s*(\d+) fail/.exec(run.out)?.[1]} fail (exit ${run.code})`);
      for (const fail of fails.slice(0, 6)) console.log(`       ${fail}`);
      if (fails.length > 6) console.log(`       ... and ${fails.length - 6} more`);
    }
  }
} finally {
  writeFileSync(file, original);
}
console.log(`labels.ts restored: ${readFileSync(file, 'utf8') === original}`);
