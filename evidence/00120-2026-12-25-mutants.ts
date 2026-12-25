// One text edit at a time over the change's files, the test suite after each, the file restored.
// Start it from the root of a scratch checkout of the commit: bun <path>/mutants.ts
// Each edit runs the three focused files first; an edit they let through then runs the whole suite.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const FOCUSED = [
  'skills/fix-github-issue/lib/agent.sizing.test.ts',
  'skills/carve-github-issue/lib/validate.test.ts',
  'skills/carve-github-issue/lib/knife.test.ts',
];
const RUBRIC = '{{SIZING_RUBRIC}}\n';
const PARA =
  'Size each authored piece independently, including its tests and proof, before comparing it\nto the **{{CEILING}}**-point ceiling on the scale `{{SCALE}}`. The ceiling is a limit on\nscope, not a reason to lower an estimate. Split an oversized piece further, or return\n`indivisible` when no admissible cut fits.\n';
type Edit = { id: string; what: string; file: string; find: string; replace: string; nth?: number };
const edits: Edit[] = [
  { id: 'M01', what: 'appraise.md no longer renders the rubric', file: 'skills/appraise-github-issues/prompts/appraise.md', find: RUBRIC, replace: '' },
  { id: 'M02', what: 'carve.md no longer renders the rubric', file: 'skills/carve-github-issue/prompts/carve.md', find: RUBRIC, replace: '' },
  { id: 'M03', what: 'revisit.md no longer renders the rubric', file: 'skills/carve-github-issue/prompts/revisit.md', find: RUBRIC, replace: '' },
  { id: 'M04', what: 'confirm-carve.md no longer renders the rubric', file: 'skills/carve-github-issue/prompts/confirm-carve.md', find: RUBRIC, replace: '' },
  { id: 'M05', what: 'the rubric loses the proof rule', file: 'skills/fix-github-issue/references/sizing.md', find: ' Count the\nproof the change will owe as part of its size.', replace: '' },
  { id: 'M06', what: 'the rubric loses the repository-scale precedence', file: 'skills/fix-github-issue/references/sizing.md', find: "; where that scale differs from the table below, the\nrepository's scale wins", replace: '' },
  { id: 'M07', what: 'the rubric loses a table row (13 points)', file: 'skills/fix-github-issue/references/sizing.md', find: '| 13 | 2 to 3 days spanning several components |\n', replace: '' },
  { id: 'M08', what: 'the rubric is inserted after values are substituted', file: 'skills/fix-github-issue/lib/agent.ts', find: "  let template = readFileSync(found, 'utf8');\n  if (template.includes('{{SIZING_RUBRIC}}')) {\n    template = template.replaceAll(\n      '{{SIZING_RUBRIC}}',\n      readFileSync(new URL('../references/sizing.md', import.meta.url), 'utf8').trimEnd(),\n    );\n  }\n  return renderTemplate(ctx, template, vars);", replace: "  return renderTemplate(ctx, readFileSync(found, 'utf8'), vars).replaceAll(\n    '{{SIZING_RUBRIC}}',\n    readFileSync(new URL('../references/sizing.md', import.meta.url), 'utf8').trimEnd(),\n  );" },
  { id: 'M09', what: 'the confirmer is no longer given the ceiling and the scale', file: 'skills/carve-github-issue/lib/knife.ts', find: "      MODE: mode,\n      CEILING: String(k.knobs.ceiling),\n      SCALE: k.ctx.knobs.pointScale.join(', '),\n", replace: '      MODE: mode,\n' },
  { id: 'M10', what: 'size-mismatch is not a finding in carve mode', file: 'skills/carve-github-issue/lib/carve.ts', find: "    'overreach',\n    'size-mismatch',\n", replace: "    'overreach',\n", nth: 1 },
  { id: 'M11', what: 'size-mismatch is not a finding in revisit mode', file: 'skills/carve-github-issue/lib/carve.ts', find: "    'overreach',\n    'size-mismatch',\n", replace: "    'overreach',\n", nth: 2 },
  { id: 'M12', what: 'size-mismatch counts as agreement', file: 'skills/carve-github-issue/lib/carve.ts', find: "  'hand-off-agree',\n];", replace: "  'hand-off-agree',\n  'size-mismatch',\n];" },
  { id: 'M13', what: 'confirmation item 6 no longer names the ceiling and the scale', file: 'skills/carve-github-issue/prompts/confirm-carve.md', find: ' or a piece over the **{{CEILING}}**-point ceiling on `{{SCALE}}`', replace: '' },
  { id: 'M14', what: 'confirmation item 6 no longer names the size-mismatch finding', file: 'skills/carve-github-issue/prompts/confirm-carve.md', find: ' and `finding: "size-mismatch"`', replace: '' },
  { id: 'M15', what: 'the confirmation answer shape no longer lists size-mismatch', file: 'skills/carve-github-issue/prompts/confirm-carve.md', find: 'overreach | size-mismatch | ', replace: 'overreach | ' },
  { id: 'M16', what: 'confirmation item 6 no longer asks for both sizes in the reason', file: 'skills/carve-github-issue/prompts/confirm-carve.md', find: 'name the piece, the proposed points, and your points in `reason`, with', replace: 'answer with' },
  { id: 'M17', what: 'carve.md loses the paragraph on sizing each piece before the ceiling', file: 'skills/carve-github-issue/prompts/carve.md', find: PARA, replace: '' },
  { id: 'M18', what: 'revisit.md loses the paragraph on sizing each piece before the ceiling', file: 'skills/carve-github-issue/prompts/revisit.md', find: PARA, replace: '' },
];

function run(args: string[]): { code: number | null; failed: string[]; timedOut: boolean } {
  const proc = Bun.spawnSync(['timeout', '-s', 'KILL', '240', 'bun', 'test', ...args], {
    cwd: root,
    env: { ...process.env, NO_COLOR: '1' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const text = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const failed = [...new Set(text.split('\n').filter((l) => l.startsWith('(fail) ')).map((l) => l.replace(/ \[[\d.]+ms\]$/, '')))];
  return { code: proc.exitCode, failed, timedOut: proc.exitCode === 137 || proc.exitCode === null };
}

const clean = run(FOCUSED);
console.log(`unedited: focused files exit ${clean.code}, ${clean.failed.length} failing`);
let caught = 0;
let caughtByWhole = 0;
const through: string[] = [];
for (const edit of edits) {
  const path = join(root, edit.file);
  const before = readFileSync(path, 'utf8');
  const parts = before.split(edit.find);
  const nth = edit.nth ?? 1;
  if (parts.length - 1 < nth) {
    console.log(`${edit.id} | ${edit.what} | NOT APPLIED: the text to replace occurs ${parts.length - 1} times in ${edit.file}`);
    continue;
  }
  const after = parts.slice(0, nth).join(edit.find) + edit.replace + parts.slice(nth).join(edit.find);
  writeFileSync(path, after);
  try {
    const focused = run(FOCUSED);
    if (focused.failed.length > 0 || focused.code !== 0) {
      caught++;
      console.log(`${edit.id} | ${edit.what} | ${edit.file} | focused files: ${focused.failed.length} failing${focused.timedOut ? ' (did not end)' : ''}`);
      for (const f of focused.failed.slice(0, 6)) console.log(`      ${f}`);
      if (focused.failed.length > 6) console.log(`      and ${focused.failed.length - 6} more`);
    } else {
      const whole = run([]);
      if (whole.failed.length > 0 || whole.code !== 0) {
        caughtByWhole++;
        console.log(`${edit.id} | ${edit.what} | ${edit.file} | focused files: 0 failing; whole suite: ${whole.failed.length} failing${whole.timedOut ? ' (did not end)' : ''}`);
        for (const f of whole.failed.slice(0, 6)) console.log(`      ${f}`);
      } else {
        through.push(edit.id);
        console.log(`${edit.id} | ${edit.what} | ${edit.file} | focused files: 0 failing; whole suite: 0 failing (exit ${whole.code})`);
      }
    }
  } finally {
    writeFileSync(path, before);
  }
}
console.log('');
console.log(`${edits.length} edits: ${caught} fail a focused file, ${caughtByWhole} fail only elsewhere in the suite, ${through.length} fail nothing${through.length ? ` (${through.join(', ')})` : ''}`);
