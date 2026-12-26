// One-edit-at-a-time pass over skills/fix-github-issue/lib/labels.ts.
// Usage: bun mutants.ts <scratch checkout> <sync probe output at the unedited head>
// For each edit: apply it in the scratch checkout, run the two committed label test files, run
// transition-probe.ts in both modes, restore the file. Never run in a checkout that matters.
import { readFileSync, writeFileSync } from 'node:fs';

const checkout = process.argv[2];
const headSync = process.argv[3];
const here = import.meta.dir;
const file = `${checkout}/skills/fix-github-issue/lib/labels.ts`;
const original = readFileSync(file, 'utf8');
const TESTS = [
  'skills/fix-github-issue/lib/labels.rate-limit.test.ts',
  'skills/fix-github-issue/lib/labels.test.ts',
];

type Edit = { id: string; what: string; find: string; replace: string; nth?: number };
const notWaiting = (id: string, name: string, steps: string): Edit => ({
  id,
  what: `${name} makes its commands at once`,
  find: `return waiting(ctx, ${steps});`,
  replace: `return (async () => atOnce(ctx, ${steps}))();`,
});
const HANDED_BACK = '      turn = transition.throw(error);\n      continue;';
const ANSWERED = '    turn = transition.next(answer);';
const NOT_FOUND = "if (unanswered(error) || !/not found/i.test((error as Error).message)) throw error;";
const TOLD = 'if (closedAt === null || !ctx.onClosed) return;';
const EDITS: Edit[] = [
  // The driver that waits
  { id: 'A1', what: 'waiting driver: a write goes through the synchronous `mutate`', find: "if ('write' in step) await mutateWaiting(ctx, step.write, step.cmd);", replace: "if ('write' in step) mutate(ctx, step.write, step.cmd);" },
  { id: 'A2', what: 'waiting driver: a `gh` read goes through the synchronous `sh`', find: "else if ('read' in step) answer = await ghWaiting(ctx, step.read);", replace: "else if ('read' in step) answer = sh(ctx, ['gh', ...step.read]);" },
  { id: 'A3', what: "waiting driver: an injected tracker's view is not waited on", find: 'else answer = await throughRateLimit(ctx, () => ctx.io?.view?.(step.view));', replace: 'else answer = ctx.io?.view?.(step.view);' },
  { id: 'A4', what: 'waiting driver: a failure is thrown out, not handed back to the transition', find: HANDED_BACK, nth: 2, replace: '      throw error;' },
  { id: 'A5', what: 'synchronous driver: a failure is thrown out, not handed back to the transition', find: HANDED_BACK, nth: 1, replace: '      throw error;' },
  { id: 'A6', what: "waiting driver: a read's answer is not handed back", find: ANSWERED, nth: 2, replace: '    turn = transition.next();' },
  { id: 'A7', what: "synchronous driver: a read's answer is not handed back", find: ANSWERED, nth: 1, replace: '    turn = transition.next();' },
  // The guards on the three catches
  { id: 'B1', what: '`unanswered` no longer counts an exhausted wait', find: 'error instanceof RateLimitWaitExhausted || error instanceof RunStopping;', replace: 'error instanceof RunStopping;' },
  { id: 'B2', what: '`unanswered` no longer counts a stop', find: 'error instanceof RateLimitWaitExhausted || error instanceof RunStopping;', replace: 'error instanceof RateLimitWaitExhausted;' },
  { id: 'B3', what: 'label ensure: the `already exists` catch loses its guard', find: 'if (unanswered(error) || !/already exists/i.test((error as Error).message)) throw error;', replace: 'if (!/already exists/i.test((error as Error).message)) throw error;' },
  { id: 'B4', what: 'count mark: the `not found` catch loses its guard', find: NOT_FOUND, nth: 1, replace: 'if (!/not found/i.test((error as Error).message)) throw error;' },
  { id: 'B5', what: 'coded-by mark: the `not found` catch loses its guard', find: NOT_FOUND, nth: 2, replace: 'if (!/not found/i.test((error as Error).message)) throw error;' },
  { id: 'B6', what: 'pending-close read: the catch-all loses its guard', find: '      if (unanswered(error)) throw error;\n', replace: '' },
  { id: 'B7', what: 'label ensure: the label is remembered before its create is made', find: '  if (ensuredLabels.has(key)) return;\n  try {', replace: '  if (ensuredLabels.has(key)) return;\n  if (!ctx.dryRun) ensuredLabels.add(key);\n  try {' },
  { id: 'B8', what: 'label ensure: a dry run remembers the label', find: '  if (!ctx.dryRun) ensuredLabels.add(key);', replace: '  ensuredLabels.add(key);' },
  // Each waiting export made not to wait
  notWaiting('C1', 'ensureLabelsWaiting', 'ensureLabelsSteps()'),
  notWaiting('C2', 'ensureLabelWaiting', 'ensureLabelSteps(ctx, label, color, description)'),
  notWaiting('C3', 'recordCountWaiting', 'recordCountSteps(ctx, kind, issue, previous)'),
  notWaiting('C4', 'clearCountWaiting', 'clearCountSteps(ctx, kind, issue)'),
  notWaiting('C5', 'recordCodedByWaiting', 'recordCodedBySteps(ctx, issue, maker)'),
  notWaiting('C6', 'sendToDlqWaiting', 'sendToDlqSteps(ctx, issue, phase, reason)'),
  notWaiting('C7', 'liftDlqWaiting', 'liftDlqSteps(issue, labels)'),
  notWaiting('C8', 'repairDurableStateWaiting', 'repairDurableStateSteps(ctx, all, skipLabels, caps)'),
  { id: 'C9', what: 'closeIssueWaiting makes its commands at once', find: 'const closedAt = await waiting(ctx, closeIssueSteps(ctx, issue, comment, event));', replace: 'const closedAt = atOnce(ctx, closeIssueSteps(ctx, issue, comment, event));' },
  notWaiting('C10', 'parkIssueWaiting', 'parkIssueSteps(issue, reason)'),
  // The transitions themselves, which both forms run
  { id: 'D1', what: 'recordCount: the old count is left on from 1 to 2', find: '  if (previous > 0) {', replace: '  if (previous > 1) {' },
  { id: 'D2', what: 'recordCount: a label gone at the mark is not forgotten before it is ensured again', find: '    forgetLabel(ctx, label);\n', nth: 1, replace: '' },
  { id: 'D3', what: 'recordCodedBy: a label gone at the mark is not forgotten before it is ensured again', find: '    forgetLabel(ctx, label);\n', nth: 2, replace: '' },
  { id: 'D4', what: "sendToDlq: the phase's counter is not cleared", find: '  if (counter) yield* clearCountSteps(ctx, counter, issue);', replace: '  if (!counter) yield* clearCountSteps(ctx, counter as never, issue);' },
  { id: 'D5', what: 'clearCount: removes the labels that are not counts', find: '  const current = names.filter((name) => name.startsWith(prefix));', replace: '  const current = names.filter((name) => !name.startsWith(prefix));' },
  { id: 'D6', what: 'liftDlq: lifts the labels that are not dead letters', find: '  const lifted = labels.map((l) => l.name).filter(isDlqLabel);', replace: '  const lifted = labels.map((l) => l.name).filter((name) => !isDlqLabel(name));' },
  { id: 'D7', what: 'ensureLabels: a label already listed is created again', find: '    if (existing.has(name)) continue;\n', replace: '' },
  { id: 'D8', what: 'repair: counts are cleared on issues that are not dead-lettered', find: '    if (dlq && counts.length > 0) {', replace: '    if (!dlq && counts.length > 0) {' },
  { id: 'D9', what: 'closeIssue: a dry run goes on to read the close time', find: '  if (ctx.dryRun) return null;\n', replace: '' },
  { id: 'D10', what: 'closeIssue: a dry run reads the thread for a pending announcement', find: '  if (ctx.dryRun) return false;\n', replace: '' },
  { id: 'D11', what: 'closeIssue: a pending announcement is posted again', find: '  if (!(yield* pendingCloseSteps(ctx, issue, marker))) {', replace: '  if ((yield* pendingCloseSteps(ctx, issue, marker)) || true) {' },
  { id: 'D12', what: 'closeIssue: an announcement on a closed thread counts as pending', find: "  if (thread.state !== 'OPEN') return false;\n", replace: '' },
  { id: 'D13', what: 'closeIssue (synchronous): the driver is never told', find: TOLD, nth: 1, replace: 'if (closedAt !== undefined) return;' },
  { id: 'D14', what: 'closeIssueWaiting: the driver is never told', find: TOLD, nth: 2, replace: 'if (closedAt !== undefined) return;' },
  { id: 'D15', what: "a throw of the driver's `onClosed` is propagated", find: '    ctx.log(`  onClosed for #${event.issue} threw: ${(error as Error).message}`);', replace: '    throw error;' },
  { id: 'D16', what: 'closeIssue: a close reason of `obsolete` is recorded as completed', find: "      ? 'not planned'\n      : 'completed';", replace: "      ? 'completed'\n      : 'completed';" },
];

function apply(edit: Edit): string {
  const parts = original.split(edit.find);
  const nth = edit.nth ?? 1;
  const expected = edit.nth === undefined ? 2 : undefined;
  if (parts.length < nth + 1 || (expected && parts.length !== expected))
    throw new Error(`${edit.id}: found ${parts.length - 1} occurrences of its text`);
  return parts.slice(0, nth).join(edit.find) + edit.replace + parts.slice(nth).join(edit.find);
}
const sh = (cmd: string[], cwd: string) => {
  const proc = Bun.spawnSync(['timeout', '-s', 'KILL', '180', ...cmd], { cwd, stdout: 'pipe', stderr: 'pipe' });
  return { code: proc.exitCode, out: proc.stdout.toString() + proc.stderr.toString() };
};
const body = (text: string) => text.split('\n').filter((line) => !line.startsWith('#')).join('\n').trim();
const headBody = body(readFileSync(headSync, 'utf8'));

console.log(`# one edit at a time to skills/fix-github-issue/lib/labels.ts (${EDITS.length} edits)`);
console.log('# tests: bun test labels.rate-limit.test.ts labels.test.ts; probe: transition-probe.ts waiting, and sync against the unedited head');
console.log();
let killed = 0;
const survivors: string[] = [];
const unseen: string[] = [];
try {
  // Control: the unedited file passes everything.
  const tests = sh(['bun', 'test', ...TESTS], checkout);
  const waited = sh([`${here}/run-probe.sh`, checkout, 'waiting'], here);
  const sync = sh([`${here}/run-probe.sh`, checkout, 'sync'], here);
  console.log(`unedited  tests: ${/\n\s*(\d+) pass/.exec(tests.out)?.[1]} pass, ${/\n\s*(\d+) fail/.exec(tests.out)?.[1]} fail (exit ${tests.code}); probe waiting: ${/(\d+ scenes checked.*)/.exec(waited.out)?.[1]}; probe sync: ${body(sync.out) === headBody ? 'same as the head' : 'DIFFERS from the head'}`);
  console.log();
  for (const edit of EDITS) {
    writeFileSync(file, apply(edit));
    const run = sh(['bun', 'test', ...TESTS], checkout);
    const fails = [...new Set(run.out.split('\n').filter((line) => line.startsWith('(fail)')).map((line) => line.replace(/ \[[\d.]+ms\]$/, '')))];
    const dead = run.code !== 0;
    const waitingProbe = sh([`${here}/run-probe.sh`, checkout, 'waiting'], here);
    const tally = /(\d+) scenes checked, \d+ as expected, (\d+) not/.exec(waitingProbe.out);
    const probeWaiting = waitingProbe.code === 0 ? 'passes' : tally ? `${tally[2]} of ${tally[1]} scenes fail` : `stops (exit ${waitingProbe.code})`;
    const syncProbe = sh([`${here}/run-probe.sh`, checkout, 'sync'], here);
    const syncSame = body(syncProbe.out) === headBody;
    const seenByProbe = waitingProbe.code !== 0 || !syncSame;
    if (dead) killed++;
    else survivors.push(edit.id);
    if (!seenByProbe) unseen.push(edit.id);
    console.log(`${edit.id.padEnd(4)} ${edit.what}`);
    console.log(`     committed tests: ${dead ? `FAIL (${fails.length} failing${fails.length === 0 ? `, exit ${run.code}` : ''})` : 'pass (the edit survives)'}; probe waiting: ${probeWaiting}; probe sync: ${syncSame ? 'same as the head' : 'differs from the head'}`);
    for (const fail of fails.slice(0, 2)) console.log(`       ${fail}`);
    if (fails.length > 2) console.log(`       ... and ${fails.length - 2} more`);
  }
} finally {
  writeFileSync(file, original);
}
console.log();
console.log(`${EDITS.length} edits: ${killed} fail the committed tests, ${survivors.length} survive them${survivors.length ? ` (${survivors.join(', ')})` : ''}`);
console.log(`edits neither probe mode sees: ${unseen.length ? unseen.join(', ') : 'none'}`);
console.log(`labels.ts restored: ${readFileSync(file, 'utf8') === original}`);
