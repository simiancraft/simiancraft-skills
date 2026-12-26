/**
 * Break-it controls for the change that gives each issue a scratch folder on disk (issue 308):
 * `issueScratch` and `removeIssueScratch` (lib/scratch.ts), the launch in `runAgentOnce`
 * (lib/agent.ts), the removal in `closeIssue` (lib/labels.ts), the refused variable
 * (lib/config.ts), and the rule in the four prompts.
 *
 *   bun 00320-2026-12-26-mutants.ts                  every edit, against the two test files the change touches
 *   bun 00320-2026-12-26-mutants.ts --whole-suite a4,l3   the named edits, against the whole suite
 *
 * Run from the root of a scratch checkout of the commit (the checkout is `process.cwd()`). Each
 * edit is one behavioural change, made as one find-and-replace; the text to find must occur exactly
 * once in its file as committed, or the edit is reported `not applied` and nothing runs. After each
 * run the touched file is restored with `git checkout -- <file>`, and `git status --porcelain` is
 * printed at the end, which must be empty. Never run this in a checkout that holds work.
 *
 * Verdicts: `killed` (at least one test failed; how many, and the first one's name), `survived`
 * (no test failed), `never ended` (stopped at the time limit), `not applied`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const checkout = realpathSync(process.cwd());
const wholeSuiteAt = process.argv.indexOf('--whole-suite');
const wholeSuite = wholeSuiteAt > 0 ? (process.argv[wholeSuiteAt + 1] ?? '').split(',') : null;

const AGENT = 'skills/fix-github-issue/lib/agent.ts';
const LABELS = 'skills/fix-github-issue/lib/labels.ts';
const SCRATCH = 'skills/fix-github-issue/lib/scratch.ts';
const CONFIG = 'skills/fix-github-issue/lib/config.ts';
const FOCUSED = [
  'skills/fix-github-issue/lib/scratch.test.ts',
  'skills/fix-github-issue/lib/work-lanes.test.ts',
];

type Edit = { id: string; what: string; file: string; find: string; replace: string };

const ENV =
  '  const childEnv = {\n    ...inherited,\n    ...environment,\n    ...(scratch ? { TMPDIR: scratch } : {}),\n    LOOP_ROLE: role,\n  };\n';
const MAKE = '  const scratch = issueScratch(ctx, issue);\n  if (scratch) mkdirSync(scratch, { recursive: true });\n';
const REMOVE =
  "  if (ctx.dryRun) return;\n  // Finished: no seat runs on a closed issue, and what its scratch was for is on the tracker by now.\n  removeIssueScratch(ctx, issue);\n";
const CLOSE_WRITE =
  "  mutate(ctx, `close #${issue}`, ['gh', 'issue', 'close', String(issue), '--reason', stateReason]);\n";
const RULE = 'Scratch work goes under `$TMPDIR`, never under a literal `/tmp` path.';

const edits: Edit[] = [
  // the launch
  { id: 'a1', what: 'launch: TMPDIR is not set in the agent\'s environment', file: AGENT, find: '    ...(scratch ? { TMPDIR: scratch } : {}),\n', replace: '' },
  { id: 'a2', what: 'launch: the folder is not made before the launch', file: AGENT, find: MAKE, replace: '  const scratch = issueScratch(ctx, issue);\n' },
  { id: 'a3', what: 'launch: a TMPDIR the driver inherited goes over the folder', file: AGENT, find: ENV, replace: '  const childEnv = {\n    ...(scratch ? { TMPDIR: scratch } : {}),\n    ...inherited,\n    ...environment,\n    LOOP_ROLE: role,\n  };\n' },
  { id: 'a4', what: 'launch: a TMPDIR in the turn\'s CI environment goes over the folder', file: AGENT, find: ENV, replace: '  const childEnv = {\n    ...inherited,\n    ...(scratch ? { TMPDIR: scratch } : {}),\n    ...environment,\n    LOOP_ROLE: role,\n  };\n' },
  { id: 'a5', what: 'launch: the folder is made in a dry run of a real engine too', file: AGENT, find: '  if (ctx.dryRun && !isFixture(seat)) {\n', replace: '  { const early = issueScratch(ctx, issue); if (early) mkdirSync(early, { recursive: true }); }\n  if (ctx.dryRun && !isFixture(seat)) {\n' },
  { id: 'a6', what: 'launch: every issue is given the folder of issue 1', file: AGENT, find: '  const scratch = issueScratch(ctx, issue);\n', replace: '  const scratch = issueScratch(ctx, issue > 0 ? 1 : issue);\n' },
  // the removal
  { id: 'l1', what: 'close: the folder is never removed', file: LABELS, find: '  removeIssueScratch(ctx, issue);\n', replace: '' },
  { id: 'l2', what: 'close: the folder is removed in a dry run too', file: LABELS, find: REMOVE, replace: '  removeIssueScratch(ctx, issue);\n  if (ctx.dryRun) return;\n' },
  { id: 'l3', what: 'close: the folder is removed before the close write, so a close that fails loses it', file: LABELS, find: CLOSE_WRITE, replace: `  if (!ctx.dryRun) removeIssueScratch(ctx, issue);\n${CLOSE_WRITE}` },
  { id: 'l4', what: 'close: the folder is removed only after onClosed has returned', file: LABELS, find: "    ctx.log(`  onClosed for #${issue} threw: ${(error as Error).message}`);\n  }\n}\n", replace: "    ctx.log(`  onClosed for #${issue} threw: ${(error as Error).message}`);\n  }\n  removeIssueScratch(ctx, issue);\n}\n" },
  { id: 'l5', what: 'dead letter: the folder is removed when an issue is dead-lettered', file: LABELS, find: 'export function sendToDlq(ctx: Context, issue: number, phase: DlqPhase, reason: string): void {\n', replace: 'export function sendToDlq(ctx: Context, issue: number, phase: DlqPhase, reason: string): void {\n  removeIssueScratch(ctx, issue);\n' },
  { id: 'l6', what: 'park: the folder is removed when an issue is held for a person', file: LABELS, find: 'export function parkIssue(ctx: Context, issue: number, reason: string): void {\n', replace: 'export function parkIssue(ctx: Context, issue: number, reason: string): void {\n  removeIssueScratch(ctx, issue);\n' },
  { id: 'l7', what: 'close: only a merged issue loses its folder', file: LABELS, find: '  removeIssueScratch(ctx, issue);\n', replace: "  if (event.kind === 'merged') removeIssueScratch(ctx, issue);\n" },
  { id: 'l8', what: 'close: an answered issue keeps its folder', file: LABELS, find: '  removeIssueScratch(ctx, issue);\n', replace: "  if (event.kind !== 'answered') removeIssueScratch(ctx, issue);\n" },
  // the folder
  { id: 's1', what: 'folder: a turn on no issue (0) is given a folder', file: SCRATCH, find: 'issue <= 0', replace: 'issue < 0' },
  { id: 's2', what: 'folder: the main checkout may sit inside it', file: SCRATCH, find: '  return main === scratch || main.startsWith(`${scratch}/`) ? null : scratch;\n', replace: '  return main === scratch ? null : scratch;\n' },
  { id: 's3', what: 'folder: it may be the main checkout itself', file: SCRATCH, find: '  return main === scratch || main.startsWith(`${scratch}/`) ? null : scratch;\n', replace: '  return main.startsWith(`${scratch}/`) ? null : scratch;\n' },
  { id: 's4', what: 'folder: it is the lane\'s own path, <worktreeRoot>/issue-<n>', file: SCRATCH, find: "ctx.project.worktreeRoot, 'tmp', `issue-${issue}`", replace: 'ctx.project.worktreeRoot, `issue-${issue}`' },
  { id: 's5', what: 'folder: it is resolved from where the driver was started, not from the main checkout', file: SCRATCH, find: 'const scratch = resolve(ctx.repoRoot, ', replace: 'const scratch = resolve(ctx.invokeRoot, ' },
  { id: 's6', what: 'folder: it is /tmp/issue-<n>, off the worktree root', file: SCRATCH, find: "resolve(ctx.repoRoot, ctx.project.worktreeRoot, 'tmp', `issue-${issue}`)", replace: "resolve('/tmp', `issue-${issue}`)" },
  { id: 's7', what: 'removal: a failure to remove is thrown, not logged', file: SCRATCH, find: "    ctx.log(`  could not remove the scratch folder of #${issue}: ${(error as Error).message}`);\n", replace: '    throw error;\n' },
  { id: 's8', what: 'removal: a failure to remove is swallowed without a log line', file: SCRATCH, find: "    ctx.log(`  could not remove the scratch folder of #${issue}: ${(error as Error).message}`);\n", replace: '    void error;\n' },
  { id: 's9', what: 'removal: only an empty folder is removed', file: SCRATCH, find: 'rmSync(scratch, { recursive: true, force: true })', replace: 'rmSync(scratch, { recursive: false, force: true })' },
  { id: 's10', what: 'removal: the whole <worktreeRoot>/tmp directory is removed', file: SCRATCH, find: 'if (scratch) rmSync(scratch, { recursive: true, force: true });', replace: "if (scratch) rmSync(resolve(scratch, '..'), { recursive: true, force: true });" },
  // the config
  { id: 'c1', what: 'config: project.ciEnvironment may name TMPDIR', file: CONFIG, find: "const DRIVER_VARIABLES = ['ANTHROPIC_API_KEY', 'LOOP_ROLE', 'TMPDIR'];", replace: "const DRIVER_VARIABLES = ['ANTHROPIC_API_KEY', 'LOOP_ROLE'];" },
  // the prompts
  ...(
    [
      ['p1', 'skills/code-github-issue/prompts/code.md', '**Scratch work goes under `$TMPDIR`, never under a literal `/tmp` path.**'],
      ['p2', 'skills/prove-github-issue/prompts/prove.md', '**Scratch work goes under `$TMPDIR`, never under a literal `/tmp` path.**'],
      ['p3', 'skills/prove-github-issue/prompts/prove-only.md', '**Scratch work goes under `$TMPDIR`, never under a literal `/tmp` path.**'],
      ['p4', 'skills/fix-github-issue/prompts/review.md', RULE],
    ] as const
  ).map(([id, file, find]) => ({
    id,
    what: `prompt: ${file.split('/').pop()} does not name $TMPDIR as the place for scratch work`,
    file,
    find,
    replace: find.startsWith('**') ? '**Scratch work goes wherever suits.**' : 'Scratch work goes wherever suits.',
  })),
];

function run(cmd: string[], timeoutMs: number) {
  const { CLAUDECODE: _c, ...env } = process.env;
  return spawnSync(cmd[0] as string, cmd.slice(1), {
    cwd: checkout,
    env: { ...env, NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 256 * 1024 * 1024,
  });
}

console.log(`break-it controls at ${run(['git', 'rev-parse', 'HEAD'], 10000).stdout.trim()}`);
console.log(
  wholeSuite
    ? `each named edit against the whole suite (bun test)`
    : `each edit against: bun test ${FOCUSED.join(' ')}`,
);
{
  const clean = run(['bun', 'test', ...(wholeSuite ? [] : FOCUSED)], 900000);
  const text = `${clean.stdout}${clean.stderr}`;
  console.log(
    `unedited: exit ${clean.status}; ${/^\s*\d+ pass$/m.exec(text)?.[0].trim()}, ${/^\s*\d+ fail$/m.exec(text)?.[0].trim() ?? '0 fail'}\n`,
  );
}

const tally: Record<string, number> = {};
for (const edit of edits) {
  if (wholeSuite && !wholeSuite.includes(edit.id)) continue;
  const path = join(checkout, edit.file);
  const original = readFileSync(path, 'utf8');
  let verdict: string;
  if (original.split(edit.find).length !== 2) {
    verdict = 'not applied (the text to find does not occur exactly once)';
  } else {
    writeFileSync(path, original.replace(edit.find, edit.replace));
    const result = run(['bun', 'test', ...(wholeSuite ? [] : FOCUSED)], 900000);
    const text = `${result.stdout}${result.stderr}`;
    // bun names a failing test where it fails and again in its closing summary; each is counted once.
    const failed = [...new Set([...text.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((m) => m[1]))];
    if (result.error && (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') verdict = 'never ended';
    else if (failed.length > 0) verdict = `killed (${failed.length} failed; first: ${failed[0]})`;
    else if (result.status !== 0) verdict = `killed (exit ${result.status}, no failing test named: ${text.trim().split('\n').slice(-2).join(' | ').slice(0, 200)})`;
    else verdict = 'survived';
    run(['git', 'checkout', '--', edit.file], 10000);
  }
  const kind = verdict.split(' ')[0] as string;
  tally[kind] = (tally[kind] ?? 0) + 1;
  console.log(`${edit.id.padEnd(4)} ${edit.what}\n       ${verdict}`);
}
console.log(`\n${Object.entries(tally).map(([k, n]) => `${n} ${k}`).join(', ')}`);
console.log(`git status --porcelain after the pass: ${run(['git', 'status', '--porcelain'], 10000).stdout.trim() || '(empty)'}`);
